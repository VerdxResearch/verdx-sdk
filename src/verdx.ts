/**
 * The facade. One call files a dispute and returns the sealed ruling.
 *
 * ```ts
 * const ruling = await verdx.docket({ evidence, criteria: "..." })
 * ```
 *
 * Two things that look like conveniences are actually the design:
 *
 * 1. `createVerdx()` takes no arguments and reads no wallet. The read paths --
 *    `getRuling`, `searchPrecedent`, `getBenchStats`, `getAgreementMatrix` --
 *    work with no chain adapter at all, because reading what a panel decided
 *    should not require holding a key.
 * 2. Nothing here fills in for a failure. A filing that did not reach the
 *    cluster rejects; a seal that never arrived raises `SealTimeoutError`
 *    carrying the docket id so the caller can come back for it later.
 *
 * `Unadjudicable` is a normal result and resolves normally. A panel that
 * declined to decide has told you something, and turning that into an
 * exception would push callers toward treating it as a bug to be retried.
 *
 * VERDX is an agreed arbitration tool. It is not a court, its rulings are
 * produced by models with no human review layer, and nothing it returns is
 * legal advice.
 */

import type { ArchiveClient, DocketQuery, SearchQuery } from "./archive.js"
import { createArchiveClient } from "./archive.js"
import type { AppealRequest, ChainAdapter, FiledAppeal } from "./chain/adapter.js"
import { unconfiguredChain } from "./chain/unconfigured.js"
import {
  SealTimeoutError,
  VerdxError,
  VerdxInputError,
  VerdxTimeoutError,
  isVerdxError,
} from "./errors.js"
import type { EvidenceBundle, EvidenceBundleInput } from "./evidence.js"
import { evidenceBundle, hashCriteria as hashCriteriaText, hashEvidenceBundle } from "./evidence.js"
import type { Listener } from "./events.js"
import { createEmitter } from "./events.js"
import type { HttpOptions, RequestOptions } from "./http.js"
import type { CitationLookup, DocketLookup, RulingLookup } from "./lookup.js"
import type {
  AgreementMatrix,
  BenchStats,
  DisputeClass,
  DocketPage,
  DocketStatus,
  Health,
  Metrics,
  Ruling,
  SearchResult,
} from "./types.js"
import { parseCaseCode } from "./verdict.js"

export const LAMPORTS_PER_SOL = 1_000_000_000n

/** Used when the caller names no class. Every string is accepted by the archive. */
const DEFAULT_DISPUTE_CLASS = "other"

export interface PollOptions {
  readonly intervalMs?: number
  readonly maxIntervalMs?: number
  readonly backoff?: number
  readonly maxWaitMs?: number
}

const DEFAULT_POLL: Required<PollOptions> = {
  intervalMs: 2_000,
  maxIntervalMs: 15_000,
  backoff: 1.5,
  maxWaitMs: 600_000,
}

/**
 * Time, injected.
 *
 * A test that waits ten real minutes for a seal timeout is a test nobody runs,
 * so the wait is a dependency rather than a call to the platform clock.
 */
export interface Clock {
  now(): number
  sleep(ms: number, signal?: AbortSignal): Promise<void>
}

export interface VerdxOptions extends HttpOptions {
  readonly chain?: ChainAdapter
  readonly archive?: ArchiveClient
  readonly poll?: PollOptions
  readonly clock?: Clock
}

export interface DocketInput {
  readonly evidence: EvidenceBundleInput | EvidenceBundle
  readonly criteria: string
  /** SOL as a number, lamports as a bigint. Default 0n. */
  readonly deposit?: number | bigint
  readonly disputeClass?: DisputeClass
  readonly signal?: AbortSignal
  readonly poll?: PollOptions
}

/** What came back from the cluster, plus what was committed to before it went out. */
export interface FilingReceipt {
  readonly docketId: bigint
  readonly caseCode: string
  readonly evidenceHash: string
  readonly criteriaHash: string
  readonly depositLamports: bigint
  readonly disputeClass: DisputeClass
  readonly signature: string
  readonly slot: number | null
  readonly filedAt: string
}

export type DocketEvent =
  | { readonly type: "hashed"; readonly evidenceHash: string; readonly criteriaHash: string }
  | { readonly type: "filed"; readonly receipt: FilingReceipt }
  | {
      readonly type: "waiting"
      readonly attempt: number
      readonly elapsedMs: number
      readonly status: DocketStatus | null
    }
  | { readonly type: "sealed"; readonly ruling: Ruling }
  | { readonly type: "failed"; readonly error: VerdxError }

export interface DocketHandle extends PromiseLike<Ruling> {
  /** Resolves once the filing transaction is confirmed, well before the seal. */
  readonly filing: Promise<FilingReceipt>
  on(listener: Listener<DocketEvent>): () => void
  sealed(options?: { maxWaitMs?: number; signal?: AbortSignal }): Promise<Ruling>
  abort(reason?: string): void
}

export interface AppealInput {
  readonly docket: string | bigint
  readonly deposit?: number | bigint
  readonly reason: string
  readonly signal?: AbortSignal
}

export interface Verdx extends ArchiveClient {
  readonly archive: ArchiveClient
  readonly chain: ChainAdapter
  docket(input: DocketInput): DocketHandle
  appeal(input: AppealInput): Promise<FiledAppeal>
  hashEvidence(input: EvidenceBundleInput | EvidenceBundle): Promise<string>
  hashCriteria(criteria: string): Promise<string>
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

export function solToLamports(sol: number): bigint {
  if (typeof sol !== "number" || !Number.isFinite(sol)) {
    throw new VerdxInputError(`A deposit in SOL must be a finite number, received ${String(sol)}.`)
  }
  if (sol < 0) {
    throw new VerdxInputError(`A deposit cannot be negative, received ${sol} SOL.`)
  }
  const lamports = Math.round(sol * Number(LAMPORTS_PER_SOL))
  if (!Number.isSafeInteger(lamports)) {
    throw new VerdxInputError(
      `${sol} SOL is more lamports than a JavaScript number holds exactly. Pass the amount ` +
        "as a bigint in lamports instead, so no digits are lost.",
    )
  }
  return BigInt(lamports)
}

export function lamportsToSol(lamports: bigint): number {
  return Number(lamports) / Number(LAMPORTS_PER_SOL)
}

function toLamports(deposit: number | bigint | undefined): bigint {
  if (deposit === undefined) {
    return 0n
  }
  if (typeof deposit === "bigint") {
    if (deposit < 0n) {
      throw new VerdxInputError(`A deposit cannot be negative, received ${deposit} lamports.`)
    }
    return deposit
  }
  return solToLamports(deposit)
}

function resolveDocketId(value: string | bigint): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new VerdxInputError(`${value} is not a docket id.`)
    }
    return value
  }
  const parsed = parseCaseCode(value)
  if (parsed === null) {
    throw new VerdxInputError(
      `${JSON.stringify(value)} is neither a case code nor a docket id. Use the ` +
        "NV-01-000123 form or the bare number.",
    )
  }
  return parsed
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

function unrefTimer(timer: unknown): void {
  const handle = timer as { unref?: () => void }
  if (typeof handle?.unref === "function") {
    handle.unref()
  }
}

/**
 * Wall clock and a real sleep.
 *
 * The sleep timer is deliberately not unref'd. Between two polls it is the
 * only thing on the event loop, and an unref'd timer would let a short Node
 * program exit while a docket was still waiting to seal -- the promise would
 * never settle and the caller would see neither a ruling nor an error.
 */
const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new VerdxTimeoutError("The wait was aborted.", { cause: signal.reason }))
        return
      }
      const onAbort = (): void => {
        clearTimeout(timer)
        reject(new VerdxTimeoutError("The wait was aborted.", { cause: signal?.reason }))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort)
        resolve()
      }, ms)
      signal?.addEventListener("abort", onAbort, { once: true })
    }),
}

function resolvePoll(...layers: readonly (PollOptions | undefined)[]): Required<PollOptions> {
  let merged: Required<PollOptions> = { ...DEFAULT_POLL }
  for (const layer of layers) {
    if (!layer) {
      continue
    }
    merged = {
      intervalMs: layer.intervalMs ?? merged.intervalMs,
      maxIntervalMs: layer.maxIntervalMs ?? merged.maxIntervalMs,
      backoff: layer.backoff ?? merged.backoff,
      maxWaitMs: layer.maxWaitMs ?? merged.maxWaitMs,
    }
  }
  return merged
}

function toVerdxError(error: unknown): VerdxError {
  if (isVerdxError(error)) {
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  return new VerdxError("unknown", message, { cause: error })
}

function sealTimeoutMessage(receipt: FilingReceipt, waitedMs: number): string {
  const seconds = Math.round(waitedMs / 1000)
  return (
    `${receipt.caseCode} was filed (signature ${receipt.signature}) but no ruling had been ` +
    `sealed after ${seconds} s. The docket is on chain and the panel may still seal it -- ` +
    `this is a wait that ran out, not a decision. Read it later with ` +
    `getRuling("${receipt.caseCode}").`
  )
}

// ---------------------------------------------------------------------------
// The docket flow
// ---------------------------------------------------------------------------

interface FlowDeps {
  readonly archive: ArchiveClient
  readonly chain: ChainAdapter
  readonly clock: Clock
  readonly poll: Required<PollOptions>
}

interface Budget {
  readonly promise: Promise<never>
  cancel(): void
}

/** A promise that only ever rejects: a deadline, an abort, or neither. */
function waitBudget(
  maxWaitMs: number | undefined,
  signal: AbortSignal | undefined,
  onDeadline: (waitedMs: number) => Error,
): Budget {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  const promise = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => {
      reject(
        new VerdxTimeoutError("Waiting for the seal was aborted by the caller.", {
          cause: signal?.reason,
        }),
      )
    }
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    if (maxWaitMs !== undefined && Number.isFinite(maxWaitMs)) {
      timer = setTimeout(() => {
        reject(onDeadline(maxWaitMs))
      }, maxWaitMs)
      unrefTimer(timer)
    }
  })
  // Nobody is required to lose this race, so the rejection needs a handler of
  // its own or a caller who won the race would see an unhandled rejection.
  promise.catch(() => {})

  return {
    promise,
    cancel: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      if (onAbort) {
        signal?.removeEventListener("abort", onAbort)
      }
    },
  }
}

function startDocket(deps: FlowDeps, input: DocketInput): DocketHandle {
  const emitter = createEmitter<DocketEvent>()
  const controller = new AbortController()
  let receipt: FilingReceipt | null = null
  let filingSettled = false
  let resolveFiling: (value: FilingReceipt) => void = () => {}
  let rejectFiling: (reason: unknown) => void = () => {}

  const filing = new Promise<FilingReceipt>((resolve, reject) => {
    resolveFiling = resolve
    rejectFiling = reject
  })
  // A caller is allowed to ignore `filing` entirely and just await the handle.
  // Without this no-op handler that would raise an unhandled rejection on a
  // failure that happened before the filing confirmed.
  filing.catch(() => {})

  if (input.signal) {
    const caller = input.signal
    if (caller.aborted) {
      controller.abort(caller.reason)
    } else {
      caller.addEventListener("abort", () => controller.abort(caller.reason), { once: true })
    }
  }

  async function poll(current: FilingReceipt): Promise<Ruling> {
    const startedAt = deps.clock.now()
    let attempt = 0
    let interval = deps.poll.intervalMs

    for (;;) {
      attempt += 1
      const lookup = await deps.archive.getRuling(current.caseCode, {
        signal: controller.signal,
      })
      if (lookup.state === "found") {
        return lookup.ruling
      }

      // Neither remaining state is a failure.
      //
      // `unavailable` means the archive could not be read, which says nothing
      // about whether the panel has sealed. `absent` right after filing means
      // the indexer has not caught up to a transaction that is already on
      // chain. Treating either as "no ruling exists" would abandon a live case.
      const status: DocketStatus | null =
        lookup.state === "unsealed" ? (lookup.docket?.status ?? null) : null
      const elapsedMs = deps.clock.now() - startedAt
      emitter.emit({ type: "waiting", attempt, elapsedMs, status })

      const remaining = deps.poll.maxWaitMs - elapsedMs
      if (remaining <= 0) {
        throw new SealTimeoutError(
          current.docketId,
          current.caseCode,
          elapsedMs,
          sealTimeoutMessage(current, elapsedMs),
        )
      }
      await deps.clock.sleep(Math.min(interval, remaining), controller.signal)
      interval = Math.min(deps.poll.maxIntervalMs, Math.round(interval * deps.poll.backoff))
    }
  }

  async function run(): Promise<Ruling> {
    try {
      // Built and validated before anything is hashed, so a malformed bundle
      // fails here rather than after a deposit has been signed for.
      const bundle = evidenceBundle(input.evidence)
      const evidenceHash = await hashEvidenceBundle(bundle)
      const criteriaHash = await hashCriteriaText(input.criteria)
      emitter.emit({ type: "hashed", evidenceHash, criteriaHash })

      const disputeClass: DisputeClass = input.disputeClass ?? DEFAULT_DISPUTE_CLASS
      const depositLamports = toLamports(input.deposit)

      const filed = await deps.chain.fileDocket({
        evidenceHash,
        criteriaHash,
        depositLamports,
        disputeClass,
        signal: controller.signal,
      })

      const current: FilingReceipt = {
        docketId: filed.docketId,
        caseCode: filed.caseCode,
        evidenceHash,
        criteriaHash,
        depositLamports,
        disputeClass,
        signature: filed.signature,
        slot: filed.slot,
        filedAt: filed.filedAt,
      }
      receipt = current
      emitter.emit({ type: "filed", receipt: current })
      filingSettled = true
      resolveFiling(current)

      const ruling = await poll(current)
      // Includes `Unadjudicable`. A panel that declined to decide produced a
      // result, and it resolves like any other.
      emitter.emit({ type: "sealed", ruling })
      return ruling
    } catch (error) {
      const failure = toVerdxError(error)
      emitter.emit({ type: "failed", error: failure })
      if (!filingSettled) {
        filingSettled = true
        rejectFiling(failure)
      }
      throw failure
    }
  }

  const settled = run()
  // Same reason as `filing` above: a caller who only subscribes to events must
  // not be handed an unhandled rejection. The rejection is still re-exposed
  // through `then` and `sealed`.
  settled.catch(() => {})

  async function sealed(
    options: { maxWaitMs?: number; signal?: AbortSignal } = {},
  ): Promise<Ruling> {
    if (options.maxWaitMs === undefined && options.signal === undefined) {
      return settled
    }
    // The flow keeps running when this budget runs out. Giving up on waiting
    // is not the same as giving up on the case, and the handle can still be
    // awaited afterwards.
    const budget = waitBudget(options.maxWaitMs, options.signal, (waitedMs) =>
      receipt
        ? new SealTimeoutError(
            receipt.docketId,
            receipt.caseCode,
            waitedMs,
            sealTimeoutMessage(receipt, waitedMs),
          )
        : new VerdxTimeoutError(
            `The filing transaction had not confirmed after ${waitedMs} ms, so there is no ` +
              "docket id to come back with yet.",
          ),
    )
    try {
      return await Promise.race([settled, budget.promise])
    } finally {
      budget.cancel()
    }
  }

  return {
    filing,
    on: (listener: Listener<DocketEvent>) => emitter.on(listener),
    sealed,
    abort: (reason?: string) => {
      controller.abort(reason ?? "The caller aborted this docket.")
    },
    then: <TResult1 = Ruling, TResult2 = never>(
      onfulfilled?: ((value: Ruling) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> => settled.then(onfulfilled, onrejected),
  }
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

export function createVerdx(options: VerdxOptions = {}): Verdx {
  const archive = options.archive ?? createArchiveClient(options)
  // No wallet is read, no socket is opened and no environment variable is
  // consulted for a key. An unconfigured chain refuses every write with an
  // actionable message; every read below works without it.
  const chain = options.chain ?? unconfiguredChain()
  const clock = options.clock ?? systemClock
  const basePoll = resolvePoll(options.poll)

  async function appeal(input: AppealInput): Promise<FiledAppeal> {
    const reason = input.reason?.trim()
    if (!reason) {
      throw new VerdxInputError(
        "An appeal needs a reason. State what a wider panel should re-examine.",
      )
    }
    const request: AppealRequest = {
      docketId: resolveDocketId(input.docket),
      depositLamports: toLamports(input.deposit),
      reason,
      signal: input.signal,
    }
    return chain.fileAppeal(request)
  }

  return {
    baseUrl: archive.baseUrl,
    archive,
    chain,

    getDocket: (key: string, requestOptions?: RequestOptions): Promise<DocketLookup> =>
      archive.getDocket(key, requestOptions),
    listDockets: (query?: DocketQuery, requestOptions?: RequestOptions): Promise<DocketPage> =>
      archive.listDockets(query, requestOptions),
    getRuling: (key: string, requestOptions?: RequestOptions): Promise<RulingLookup> =>
      archive.getRuling(key, requestOptions),
    searchPrecedent: (
      query?: SearchQuery,
      requestOptions?: RequestOptions,
    ): Promise<SearchResult> => archive.searchPrecedent(query, requestOptions),
    getBenchStats: (requestOptions?: RequestOptions): Promise<BenchStats> =>
      archive.getBenchStats(requestOptions),
    getAgreementMatrix: (
      requestOptions?: RequestOptions & { refresh?: boolean },
    ): Promise<AgreementMatrix> => archive.getAgreementMatrix(requestOptions),
    getMetrics: (requestOptions?: RequestOptions & { refresh?: boolean }): Promise<Metrics> =>
      archive.getMetrics(requestOptions),
    getCitations: (key: string, requestOptions?: RequestOptions): Promise<CitationLookup> =>
      archive.getCitations(key, requestOptions),
    health: (requestOptions?: RequestOptions): Promise<Health> => archive.health(requestOptions),

    docket: (input: DocketInput): DocketHandle =>
      startDocket({ archive, chain, clock, poll: resolvePoll(basePoll, input.poll) }, input),
    appeal,
    hashEvidence: (input: EvidenceBundleInput | EvidenceBundle): Promise<string> =>
      hashEvidenceBundle(input),
    hashCriteria: (criteria: string): Promise<string> => hashCriteriaText(criteria),
  }
}
