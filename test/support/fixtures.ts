/**
 * Shared test doubles and wire payloads.
 *
 * Not a `.test.ts` file, so vitest does not collect it. It exists so the wire
 * fixtures are written once: a payload copied into three suites drifts, and a
 * decoder test that passes against a stale copy of the shape proves nothing.
 *
 * Nothing here touches the network, the clock or a wallet. Every transport in
 * the suite is one of the fetch doubles below.
 */

import type { ArchiveClient } from "../../src/archive.js"
import type { ChainAdapter, FileDocketRequest, FiledDocket } from "../../src/chain/adapter.js"
import type { Clock } from "../../src/verdx.js"

/** One recorded outbound request. */
export interface FetchCall {
  readonly url: string
  readonly init: RequestInit | undefined
}

export interface FetchDouble {
  readonly impl: typeof globalThis.fetch
  readonly calls: FetchCall[]
}

/**
 * A fetch that records every call and answers from a handler.
 *
 * The handler is given the attempt index so a test can say "fail twice, then
 * succeed" -- which is the only way to observe the retry policy without a real
 * server. A fresh Response is built per call because a body can be read once.
 */
export function recordingFetch(
  handler: (url: string, attempt: number) => Response | Promise<Response>,
): FetchDouble {
  const calls: FetchCall[] = []
  const impl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url
    const attempt = calls.length
    calls.push({ url, init })
    const signal = init?.signal
    if (signal?.aborted === true) {
      throw abortError()
    }
    return await handler(url, attempt)
  }
  return { impl, calls }
}

/** A fetch that fails the test if anything reaches it. */
export function forbiddenFetch(): typeof globalThis.fetch {
  return () => {
    throw new Error("This test must not open a request.")
  }
}

/** What a runtime throws when a request is cut short by an AbortSignal. */
export function abortError(): Error {
  return Object.assign(new Error("The operation was aborted."), { name: "AbortError" })
}

/** What a runtime throws when the host could not be reached at all. */
export function networkError(): Error {
  return new TypeError("fetch failed")
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

export function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } })
}

// ---------------------------------------------------------------------------
// Wire payloads (snake_case, exactly as the service writes them)
// ---------------------------------------------------------------------------

export type Wire = Record<string, unknown>

export function verdictWire(overrides: Wire = {}): Wire {
  return {
    kind: "ForClaimant",
    claimant_bps: null,
    unadjudicable_reason: null,
    key: "ForClaimant",
    ...overrides,
  }
}

export function opinionWire(overrides: Wire = {}): Wire {
  return {
    juror_id: "seat-1",
    model_id: "model-a",
    model_fingerprint: "fp-a",
    fingerprint_note: "Statistical attribution only.",
    lens: "terms",
    verdict: verdictWire(),
    is_dissent: false,
    opinion_text: "The delivery log settles it.",
    ...overrides,
  }
}

export function rulingWire(overrides: Wire = {}): Wire {
  return {
    docket_id: 123,
    case_code: "NV-01-000123",
    round: 0,
    superseded: false,
    verdict: verdictWire(),
    no_majority: false,
    sealed_at: "2026-08-20T10:00:00Z",
    sealed_slot: 4242,
    seal_signature: "sealsig",
    ruling_text_hash: "a".repeat(64),
    ruling_text: "The panel finds for the claimant.",
    rationale_summary: "Delivery was proven.",
    evidence_hash: "b".repeat(64),
    criteria_hash: "c".repeat(64),
    bench_revision_id: "rev-1",
    panel_size: 3,
    dissent_count: 1,
    consensus_bps: 6666,
    unanimous: false,
    injection_flagged: false,
    injection_note: "",
    injection_source_note: "",
    opinions: [opinionWire()],
    dissenting_opinions: [],
    scope_note: "",
    seal_note: "",
    precommit_note: "",
    ...overrides,
  }
}

export function docketWire(overrides: Wire = {}): Wire {
  return {
    docket_id: 123,
    case_code: "NV-01-000123",
    status: "Filed",
    dispute_class: "escrow",
    evidence_hash: "b".repeat(64),
    criteria_hash: "c".repeat(64),
    criteria_text: "Was the milestone delivered.",
    deposit_lamports: "1000000000",
    claimant: null,
    respondent: null,
    filed_at: "2026-08-20T09:00:00Z",
    filed_slot: 4200,
    filed_signature: "filesig",
    ruling: null,
    rulings: [],
    rulings_sealed: 0,
    appeals: [],
    cites: [],
    cited_by: [],
    time_to_seal_seconds: null,
    scope_note: "",
    seal_note: "",
    ...overrides,
  }
}

export function metricRatioWire(overrides: Wire = {}): Wire {
  return { value: 0.25, n: 40, numerator: 10, denominator: 40, label: "25.0% (10/40)", ...overrides }
}

export function agreementCellWire(overrides: Wire = {}): Wire {
  return {
    a: "model-a",
    b: "model-b",
    agreement: metricRatioWire(),
    co_ruled_cases: 40,
    functionally_one_seat: false,
    ...overrides,
  }
}

export function agreementMatrixWire(overrides: Wire = {}): Wire {
  return {
    models: ["model-a", "model-b"],
    cells: [agreementCellWire()],
    n_models: 2,
    sample_cases: 40,
    sample_sittings: 80,
    highest_pair: null,
    highest_pair_meets_min_sample: false,
    collapse_threshold: 0.95,
    collapse_min_sample: 30,
    collapsed_pairs: [],
    collapsed_pair_count: 0,
    effective_seats: null,
    collapse_sample_note: "",
    interpretation: "",
    archive_available: true,
    computed_at: "2026-08-20T10:00:00Z",
    cached: false,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Doubles for the facade
// ---------------------------------------------------------------------------

/** Every method rejects unless a test supplies it, so no call goes unnoticed. */
export function stubArchive(overrides: Partial<ArchiveClient>): ArchiveClient {
  const unused = (name: string) => () => Promise.reject(new Error(`${name} was not expected here`))
  return {
    baseUrl: "https://archive.test",
    getDocket: unused("getDocket"),
    listDockets: unused("listDockets"),
    getRuling: unused("getRuling"),
    searchPrecedent: unused("searchPrecedent"),
    getBenchStats: unused("getBenchStats"),
    getAgreementMatrix: unused("getAgreementMatrix"),
    getMetrics: unused("getMetrics"),
    getCitations: unused("getCitations"),
    health: unused("health"),
    ...overrides,
  } as ArchiveClient
}

export interface ChainDouble extends ChainAdapter {
  readonly filings: FileDocketRequest[]
}

/** A chain that confirms a filing without a cluster, recording what it was asked to send. */
export function stubChain(filed: Partial<FiledDocket> = {}): ChainDouble {
  const filings: FileDocketRequest[] = []
  return {
    kind: "stub",
    programId: "Prog1111111111111111111111111111111111111111",
    cluster: "test",
    payer: "Pay11111111111111111111111111111111111111111",
    filings,
    fileDocket(request: FileDocketRequest): Promise<FiledDocket> {
      filings.push(request)
      return Promise.resolve({
        docketId: 123n,
        caseCode: "NV-01-000123",
        signature: "filesig",
        slot: 4200,
        filedAt: "2026-08-20T09:00:00Z",
        ...filed,
      })
    },
    fileAppeal() {
      return Promise.reject(new Error("fileAppeal was not expected here"))
    },
  }
}

/**
 * A clock that only moves when the code under test sleeps.
 *
 * The seal poll is a ten-minute loop by default. Injecting time is what makes
 * the timeout branch observable in milliseconds instead of minutes, and it is
 * also the only way to assert the elapsed figure the error reports.
 */
export function fakeClock(start = 0): Clock & { readonly sleeps: number[] } {
  let current = start
  const sleeps: number[] = []
  return {
    sleeps,
    now: () => current,
    sleep: (ms: number) => {
      sleeps.push(ms)
      current += ms
      return Promise.resolve()
    },
  }
}

/** A minimal valid evidence input, for tests about something other than evidence. */
export function evidenceInput() {
  return {
    disputeQuestion: "Was the milestone delivered before the deadline?",
    claim: "It was delivered on the 3rd.",
    respondentPosition: "Nothing arrived until the 9th.",
    items: [
      {
        id: "delivery-log",
        submittedBy: "claimant" as const,
        kind: "delivery_log",
        content: "2026-08-03T11:04Z transfer confirmed",
      },
    ],
  }
}
