/**
 * Anchor-backed chain adapter.
 *
 * It is typed structurally against the shape an Anchor `Program` object has, so
 * this package compiles and ships with no Anchor dependency, no IDL and no
 * Solana library. The caller brings the program object and the things this file
 * genuinely cannot compute or construct on its own: the next docket id, the
 * derived program addresses, and the two argument types Anchor's coder insists
 * on.
 *
 * Argument order, argument types and account names all follow the program's own
 * IDL, the one `anchor build` writes to `target/idl/verdx_bench.json`. The IDL
 * is not bundled here -- it is a build artefact and the caller supplies it with
 * the program object; what this file owes it is sending the right arguments to
 * the right accounts.
 *
 * Nothing here is allowed to look like it worked. A call this adapter cannot
 * back rejects, says what is missing and states that nothing was sent; it never
 * returns a signature it did not receive from the cluster.
 */

import {
  ChainNotConfiguredError,
  NotFoundError,
  VerdxError,
  VerdxInputError,
  WalletRequiredError,
} from "../errors.js"
import { fromHex, isHex64, toHex, utf8 } from "../hash.js"
import { formatCaseCode } from "../verdict.js"
import { READS_NEED_NO_CHAIN } from "./adapter.js"
import type {
  AppealRequest,
  ChainAdapter,
  FileDocketRequest,
  FiledAppeal,
  FiledDocket,
  OnChainDocketState,
} from "./adapter.js"

/** The System program address. Fixed by the runtime, not a configurable value. */
const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111"

/** The program caps `dispute_class` at this many UTF-8 bytes. */
const MAX_DISPUTE_CLASS_BYTES = 32

/** Highest value the `u64` fields of an instruction can carry. */
const MAX_U64 = 18_446_744_073_709_551_615n

/** Round numbers are `u8` on chain, and so is the round byte in an appeal seed. */
const MAX_U8 = 255

/** The Anchor method-builder surface this adapter uses. */
export interface AnchorMethodBuilderLike {
  accounts(accounts: Record<string, unknown>): AnchorMethodBuilderLike
  rpc(options?: unknown): Promise<string>
}

/** The Anchor `Program` surface this adapter uses. */
export interface AnchorProgramLike {
  readonly programId: { toBase58(): string }
  readonly methods: Record<string, (...args: never[]) => AnchorMethodBuilderLike>
  readonly account?: Record<string, { fetchNullable(address: unknown): Promise<unknown> }>
  readonly provider?: { publicKey?: { toBase58(): string }; connection?: unknown }
}

/**
 * The two instruction argument types this package cannot build for itself.
 *
 * Anchor serialises a `pubkey` argument through the address type's own buffer
 * and a `u64` argument through a big-number wrapper. A base58 string and a
 * JavaScript `bigint` are both rejected by that coder, so passing them would
 * fail inside the encoder rather than produce a wrong transaction -- but it
 * would fail with a message about the coder instead of about configuration.
 * Both converters are injected for the same reason `derive` is: building either
 * value needs a Solana library and this package has no dependencies.
 *
 * From code that has already loaded the library:
 *
 * ```ts
 * encode: {
 *   u64: (value) => new BN(value.toString()),
 *   address: (base58) => new PublicKey(base58),
 * }
 * ```
 */
export interface AnchorEncoders {
  /** Lamports as the big-number wrapper Anchor serialises `u64` from. */
  u64(value: bigint): unknown
  /** A base58 address as the account type Anchor serialises `pubkey` from. */
  address(base58: string): unknown
}

/**
 * Program address derivations, injected because they need curve arithmetic.
 *
 * `bench` and `docket` are declared as PDAs in the IDL, so an Anchor client
 * could resolve those two itself; `ruling` and `appeal` are not, and filing an
 * appeal needs both. The seed bytes for all four are in `pda.ts`, which is what
 * these implementations should be built from rather than from a second copy of
 * the seed strings.
 */
export interface AnchorPdaDerivations {
  bench(): Promise<unknown>
  docket(docketId: bigint): Promise<unknown>
  /** Ruling sealed in `round`. The one in force sits at `Docket.sealed_round`. */
  ruling(docketId: bigint, round: number): Promise<unknown>
  /** Appeal opening `round`, which is `Docket.round + 1`. */
  appeal(docketId: bigint, round: number): Promise<unknown>
}

export interface AnchorChainOptions {
  /** Cluster this program object talks to. Reported, never inferred. */
  readonly cluster?: string
  /**
   * Base58 signer. Falls back to the provider's public key when omitted.
   *
   * It has to be a key the program object's provider can sign with: this
   * adapter sets the account and adds no signers of its own.
   */
  readonly payer?: string | null
  /** Reads the next docket id from the Bench counter before filing. */
  readonly nextDocketId: () => Promise<bigint>
  /** Derives the PDAs. Injected because address derivation needs a Solana library. */
  readonly derive: AnchorPdaDerivations
  /** Builds the two argument types the coder will not take from plain JavaScript. */
  readonly encode: AnchorEncoders
}

function requireHash(value: string, field: string): Uint8Array {
  if (!isHex64(value)) {
    throw new VerdxInputError(
      `${field} must be 64 lowercase hex characters, received ${JSON.stringify(value)}. ` +
        "Build it with hashEvidenceBundle or hashCriteria rather than by hand.",
    )
  }
  return fromHex(value)
}

/** Lamports the instruction can actually carry, checked before anything is sent. */
function requireDeposit(value: bigint, what: string): bigint {
  if (typeof value !== "bigint") {
    throw new VerdxInputError(`${what} must be a bigint of lamports, received ${typeof value}.`)
  }
  if (value < 0n) {
    throw new VerdxInputError(`${what} cannot be negative, received ${value} lamports.`)
  }
  if (value > MAX_U64) {
    throw new VerdxInputError(
      `${what} of ${value} lamports is outside the u64 range the instruction encodes.`,
    )
  }
  return value
}

/**
 * The dispute class, checked against the program's own cap.
 *
 * Rust measures a `String` in bytes, so the limit is on UTF-8 bytes rather than
 * on characters. Checking here costs nothing; letting it through costs a
 * transaction that the program rejects after the caller has signed for it.
 */
function requireDisputeClass(value: string): string {
  if (typeof value !== "string") {
    throw new VerdxInputError(
      `disputeClass must be a string, received ${typeof value}. The program stores it on the ` +
        "docket account, so it is sent with the instruction.",
    )
  }
  const size = utf8(value).length
  if (size > MAX_DISPUTE_CLASS_BYTES) {
    throw new VerdxInputError(
      `disputeClass is ${size} UTF-8 bytes and the program caps it at ` +
        `${MAX_DISPUTE_CLASS_BYTES}. Shorten it -- the cluster would reject the transaction.`,
    )
  }
  return value
}

/**
 * A named party, or the filer when no party was named.
 *
 * A blank string counts as unnamed. It would otherwise reach the address
 * converter and fail there, reporting a malformed address rather than an
 * omitted one.
 */
function partyOrFiler(value: string | null | undefined, filer: string): string {
  const trimmed = typeof value === "string" ? value.trim() : ""
  return trimmed.length > 0 ? trimmed : filer
}

function assertNotAborted(signal: AbortSignal | undefined, what: string): void {
  if (signal?.aborted === true) {
    throw new VerdxInputError(`${what} was aborted before anything was sent to the cluster.`)
  }
}

/** Reads a field that must be present, naming the program's own path when it is not. */
function field(source: Record<string, unknown>, key: string, path: string): unknown {
  const value = source[key]
  if (value === undefined || value === null) {
    throw new VerdxError(
      "chain_decode",
      `The on-chain docket account has no ${path}. The program object's IDL does not match ` +
        "the account layout this adapter reads.",
    )
  }
  return value
}

/** Anchor hands back `BN` for `u64`; every form it can take is accepted, none guessed. */
function toBigInt(value: unknown, path: string): bigint {
  if (typeof value === "bigint") {
    return value
  }
  if (typeof value === "number" && Number.isInteger(value)) {
    return BigInt(value)
  }
  if (typeof value === "string" || typeof value === "object") {
    const text = String(value)
    if (/^-?\d+$/.test(text)) {
      return BigInt(text)
    }
  }
  throw new VerdxError("chain_decode", `${path} is not an integer: ${String(value)}`)
}

/** A `u8` counter or round number, bounded before it is used to derive anything. */
function toU8(value: unknown, path: string): number {
  const asBigInt = toBigInt(value, path)
  if (asBigInt < 0n || asBigInt > BigInt(MAX_U8)) {
    throw new VerdxError(
      "chain_decode",
      `${path} is ${asBigInt}, outside the u8 range the program stores it in.`,
    )
  }
  return Number(asBigInt)
}

function toBase58(value: unknown, path: string): string {
  if (typeof value === "string") {
    return value
  }
  const candidate = value as { toBase58?: () => string }
  if (typeof candidate?.toBase58 === "function") {
    return candidate.toBase58()
  }
  throw new VerdxError("chain_decode", `${path} is not an account address: ${String(value)}`)
}

function toText(value: unknown, path: string): string {
  if (typeof value === "string") {
    return value
  }
  throw new VerdxError("chain_decode", `${path} is not a string: ${String(value)}`)
}

function toHash(value: unknown, path: string): string {
  if (value instanceof Uint8Array) {
    return toHex(value)
  }
  if (Array.isArray(value)) {
    return toHex(Uint8Array.from(value as number[]))
  }
  throw new VerdxError("chain_decode", `${path} is not a byte array: ${String(value)}`)
}

/**
 * Anchor renders a Rust enum as `{ filed: {} }`. The label is restored to the
 * program's own spelling rather than mapped onto a shorter list -- a state the
 * SDK does not recognise is reported under the name the program wrote, not
 * folded into a neighbouring one.
 */
function toDocketState(value: unknown, path: string): string {
  if (typeof value === "string" && value.length > 0) {
    return value.charAt(0).toUpperCase() + value.slice(1)
  }
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length === 1) {
      const key = keys[0] as string
      return key.charAt(0).toUpperCase() + key.slice(1)
    }
  }
  throw new VerdxError("chain_decode", `${path} is not a docket status: ${String(value)}`)
}

/** Best printable form of a derived address, for a message a person has to act on. */
function describeAddress(value: unknown): string {
  const candidate = value as { toBase58?: () => string }
  if (typeof candidate?.toBase58 === "function") {
    return candidate.toBase58()
  }
  return String(value)
}

/**
 * Wrap an Anchor program object as a `ChainAdapter`.
 *
 * @param program An Anchor `Program` built from the VERDX bench IDL.
 * @param options The injected capabilities plus the reporting metadata.
 */
export function anchorChainAdapter(
  program: AnchorProgramLike,
  options: AnchorChainOptions,
): ChainAdapter {
  const programId = program.programId.toBase58()
  const payer = options.payer ?? program.provider?.publicKey?.toBase58() ?? null
  const cluster = options.cluster ?? "devnet"

  /**
   * The signer, or an honest refusal.
   *
   * A write with no signer cannot be assembled at all, so it fails here rather
   * than at the coder, where the message would be about a missing wallet
   * object instead of about a missing setting.
   */
  function requireSigner(what: string): string {
    if (payer === null || payer.length === 0) {
      throw new WalletRequiredError(
        `${what} and nothing was sent to the cluster. No signer is configured: this adapter was ` +
          "given neither a `payer` nor a program object whose provider carries a wallet public " +
          "key. Build the Anchor provider with a wallet that can sign, or pass `payer`. " +
          READS_NEED_NO_CHAIN,
      )
    }
    return payer
  }

  /** The instruction, or an honest refusal naming what the program object is missing. */
  function requireMethod(
    name: string,
    what: string,
  ): (...args: unknown[]) => AnchorMethodBuilderLike {
    const method = program.methods[name]
    if (typeof method !== "function") {
      throw new ChainNotConfiguredError(
        `${what} and nothing was sent to the cluster. The program object exposes no \`${name}\` ` +
          "instruction, so the IDL it was built from is not the VERDX bench IDL -- the deployed " +
          "program carries one. Rebuild the program object from the IDL `anchor build` writes " +
          `to target/idl/verdx_bench.json, for program ${programId} on ${cluster}. ` +
          READS_NEED_NO_CHAIN,
      )
    }
    return method as (...args: unknown[]) => AnchorMethodBuilderLike
  }

  /**
   * Reads one Docket account.
   *
   * A `null` account is the cluster's confirmed answer that nothing is there;
   * it is returned as `null` and never conflated with a read that failed.
   */
  async function readDocketAccount(
    docketId: bigint,
    what: string,
  ): Promise<{ address: unknown; account: Record<string, unknown> | null }> {
    const accountClient = program.account?.["docket"]
    if (accountClient === undefined) {
      throw new ChainNotConfiguredError(
        `${what} and nothing was sent to the cluster. The program object carries no \`docket\` ` +
          "account namespace, which means it was built without an IDL, so the docket record " +
          "cannot be read. Build it from the IDL `anchor build` writes to " +
          `target/idl/verdx_bench.json. ${READS_NEED_NO_CHAIN}`,
      )
    }
    const address = await options.derive.docket(docketId)
    const raw = await accountClient.fetchNullable(address)
    if (raw === null || raw === undefined) {
      return { address, account: null }
    }
    return { address, account: raw as Record<string, unknown> }
  }

  async function fileDocket(request: FileDocketRequest): Promise<FiledDocket> {
    const what = "This docket was not filed"
    assertNotAborted(request.signal, "This filing")

    const evidenceBytes = requireHash(request.evidenceHash, "evidenceHash")
    const criteriaBytes = requireHash(request.criteriaHash, "criteriaHash")
    const deposit = requireDeposit(request.depositLamports, "A filing deposit")
    const disputeClass = requireDisputeClass(request.disputeClass)
    const filer = requireSigner(what)
    const method = requireMethod("fileDocket", what)

    // The case number comes from the Bench counter, and the docket PDA seed is
    // derived from that same value. Reading it here rather than guessing keeps
    // the address the transaction touches and the id reported to the caller in
    // agreement.
    const docketId = await options.nextDocketId()
    if (typeof docketId !== "bigint" || docketId < 0n) {
      throw new VerdxError(
        "chain_decode",
        `nextDocketId() returned ${String(docketId)}, which is not a docket id. ` +
          "It must read the Bench counter and return it as a bigint.",
      )
    }

    const [bench, docket] = await Promise.all([
      options.derive.bench(),
      options.derive.docket(docketId),
    ])

    // `claimant` and `respondent` are on-chain fields, so both are always sent.
    // When the caller names neither, both carry the filer's own key: a docket is
    // routinely opened before the counterparty is identified, the program stores
    // the two addresses verbatim, and naming the filer on both sides is how a
    // self-filed docket says "not named yet" -- where a zero address would read
    // as a party that exists.
    const claimant = partyOrFiler(request.claimant, filer)
    const respondent = partyOrFiler(request.respondent, filer)

    // Six arguments, in the IDL's order: evidence_hash, criteria_hash,
    // dispute_class, claimant, respondent, deposit_lamports. The hashes go as
    // plain byte arrays, which is what the borsh `[u8; 32]` layout reads; the
    // addresses and the u64 come from the injected encoders.
    const args: unknown[] = [
      Array.from(evidenceBytes),
      Array.from(criteriaBytes),
      disputeClass,
      options.encode.address(claimant),
      options.encode.address(respondent),
      options.encode.u64(deposit),
    ]

    // Account names as the IDL declares them, camelCased the way Anchor's
    // client exposes them: filer signs and pays, bench mints the case number,
    // docket is the account being created.
    const accounts: Record<string, unknown> = {
      filer,
      bench,
      docket,
      systemProgram: SYSTEM_PROGRAM_ID,
    }

    assertNotAborted(request.signal, "This filing")

    // Past this await the transaction is on the cluster. The signature is
    // returned whatever the caller's signal says afterwards -- discarding it
    // would leave a filed docket nobody holds a receipt for.
    const signature = await method(...args)
      .accounts(accounts)
      .rpc()

    return {
      docketId,
      caseCode: formatCaseCode(docketId),
      signature,
      // Not read back. A slot this adapter did not confirm is left null rather
      // than filled in from the local clock or from an unconfirmed estimate.
      slot: null,
      filedAt: new Date().toISOString(),
    }
  }

  async function fileAppeal(request: AppealRequest): Promise<FiledAppeal> {
    const what = "This appeal was not filed"
    assertNotAborted(request.signal, "This appeal")

    const docketId = request.docketId
    if (typeof docketId !== "bigint" || docketId < 0n) {
      throw new VerdxInputError(
        `An appeal names the docket it challenges, received ${String(docketId)}.`,
      )
    }
    const deposit = requireDeposit(request.depositLamports, "An appeal deposit")
    const appellant = requireSigner(what)
    const method = requireMethod("fileAppeal", what)

    // `prior_ruling` and `appeal` are not declared as PDAs in the IDL, so an
    // Anchor client cannot resolve them; and their round numbers are held on the
    // docket account rather than being implied by the docket id. So the account
    // is read first. The ruling under appeal is the one in force, at
    // `sealed_round`, which is not always the highest round the docket reached.
    const { address: docketAddress, account } = await readDocketAccount(docketId, what)
    const caseCode = formatCaseCode(docketId)
    if (account === null) {
      throw new NotFoundError(
        caseCode,
        `${what} and nothing was sent to the cluster. Docket ${caseCode} has no account at ` +
          `${describeAddress(docketAddress)} on ${cluster}: either program ${programId} is not ` +
          "deployed to this cluster, or the docket was filed against a different program id. " +
          `${READS_NEED_NO_CHAIN}`,
      )
    }

    const round = toU8(field(account, "round", "round"), "round")
    const sealedRound = toU8(field(account, "sealedRound", "sealed_round"), "sealed_round")
    if (round >= MAX_U8) {
      throw new VerdxError(
        "chain_decode",
        `Docket ${caseCode} is at round ${round}, so the round an appeal would open does not ` +
          "fit the u8 the appeal seed carries. Nothing was sent.",
      )
    }
    const appealRound = round + 1

    const [bench, priorRuling, appeal] = await Promise.all([
      options.derive.bench(),
      options.derive.ruling(docketId, sealedRound),
      options.derive.appeal(docketId, appealRound),
    ])

    // One argument: deposit_lamports. `request.reason` is not sent because the
    // instruction has nowhere to put it -- it stays on the filing record the
    // archive indexes, which is why `AppealRequest` still carries it.
    //
    // Whether an appeal may be filed at all -- the docket must be sealed, the
    // appeal count must be under the program's limit, the deposit must clear the
    // multiplier -- is decided on chain. This adapter does not re-decide it, so
    // a refusal a caller sees is the program's own.
    const args: unknown[] = [options.encode.u64(deposit)]

    // Account names as the IDL declares them, camelCased: appellant signs and
    // pays, docket is written, prior_ruling is the ruling under appeal, appeal
    // is the account being created.
    const accounts: Record<string, unknown> = {
      appellant,
      bench,
      docket: docketAddress,
      priorRuling,
      appeal,
      systemProgram: SYSTEM_PROGRAM_ID,
    }

    assertNotAborted(request.signal, "This appeal")

    const signature = await method(...args)
      .accounts(accounts)
      .rpc()

    return {
      docketId,
      caseCode,
      round: appealRound,
      signature,
      filedAt: new Date().toISOString(),
    }
  }

  async function fetchDocketState(docketId: bigint): Promise<OnChainDocketState | null> {
    const { account } = await readDocketAccount(docketId, "On-chain docket state was not read")
    if (account === null) {
      // The cluster answered and there is no such account. Null is that
      // confirmed absence; a read that failed throws instead.
      return null
    }

    return {
      docketId: toBigInt(field(account, "docketId", "docket_id"), "docket_id"),
      filer: toBase58(field(account, "filer", "filer"), "filer"),
      claimant: toBase58(field(account, "claimant", "claimant"), "claimant"),
      respondent: toBase58(field(account, "respondent", "respondent"), "respondent"),
      evidenceHash: toHash(field(account, "evidenceHash", "evidence_hash"), "evidence_hash"),
      criteriaHash: toHash(field(account, "criteriaHash", "criteria_hash"), "criteria_hash"),
      disputeClass: toText(field(account, "disputeClass", "dispute_class"), "dispute_class"),
      depositLamports: toBigInt(
        field(account, "depositLamports", "deposit_lamports"),
        "deposit_lamports",
      ),
      unbudgetedLamports: toBigInt(
        field(account, "unbudgetedLamports", "unbudgeted_lamports"),
        "unbudgeted_lamports",
      ),
      state: toDocketState(field(account, "status", "status"), "status"),
      currentRound: toU8(field(account, "round", "round"), "round"),
      sealedRound: toU8(field(account, "sealedRound", "sealed_round"), "sealed_round"),
      appealCount: toU8(field(account, "appealCount", "appeal_count"), "appeal_count"),
      lastPanelSize: toU8(field(account, "lastPanelSize", "last_panel_size"), "last_panel_size"),
    }
  }

  return {
    kind: "anchor",
    programId,
    cluster,
    payer,
    fileDocket,
    fileAppeal,
    fetchDocketState,
  }
}
