/**
 * The facade.
 *
 * The two behaviours worth protecting are refusals that stay refusals and
 * results that stay results. A write with no chain adapter must reject rather
 * than hand back a plausible docket id nobody filed; a wait that ran out must
 * say so while keeping the docket id, because the case is still on chain. And
 * `Unadjudicable` resolves like any other outcome -- a panel that declined to
 * decide has told the caller something, and raising it as an exception would
 * push clients toward retrying a finished case.
 */

import { describe, expect, it } from "vitest"
import {
  ChainNotConfiguredError,
  SealTimeoutError,
  VerdxInputError,
  isVerdxError,
} from "../src/errors.js"
import { unconfiguredChain } from "../src/chain/unconfigured.js"
import type { Ruling, Verdict } from "../src/types.js"
import type { DocketEvent } from "../src/verdx.js"
import { LAMPORTS_PER_SOL, createVerdx, lamportsToSol, solToLamports } from "../src/verdx.js"
import {
  evidenceInput,
  fakeClock,
  forbiddenFetch,
  stubArchive,
  stubChain,
} from "./support/fixtures.js"

const BASE = "https://archive.test"

function verdict(overrides: Partial<Verdict> = {}): Verdict {
  return {
    kind: "ForClaimant",
    claimantBps: null,
    unadjudicableReason: null,
    key: "ForClaimant",
    ...overrides,
  }
}

function ruling(overrides: Partial<Ruling> = {}): Ruling {
  return {
    docketId: 123n,
    caseCode: "NV-01-000123",
    round: 0,
    superseded: false,
    verdict: verdict(),
    noMajority: false,
    sealedAt: "2026-08-20T10:00:00Z",
    sealedSlot: 4242,
    sealSignature: "sealsig",
    rulingTextHash: "a".repeat(64),
    rulingText: "text",
    rationaleSummary: "summary",
    evidenceHash: "b".repeat(64),
    criteriaHash: "c".repeat(64),
    benchRevisionId: "rev-1",
    panelSize: 3,
    dissentCount: 0,
    consensusBps: 10000,
    unanimous: true,
    injectionFlagged: false,
    injectionNote: "",
    injectionSourceNote: "",
    opinions: [],
    dissentingOpinions: [],
    scopeNote: "",
    sealNote: "",
    precommitNote: "",
    ...overrides,
  } as Ruling
}

describe("solToLamports", () => {
  it("converts whole and fractional SOL exactly", () => {
    expect(solToLamports(0)).toBe(0n)
    expect(solToLamports(1)).toBe(LAMPORTS_PER_SOL)
    expect(solToLamports(0.5)).toBe(500_000_000n)
    expect(solToLamports(0.000000001)).toBe(1n)
  })

  it("refuses a negative or non-finite amount", () => {
    expect(() => solToLamports(-0.1)).toThrow(VerdxInputError)
    expect(() => solToLamports(Number.NaN)).toThrow(VerdxInputError)
    expect(() => solToLamports(Number.POSITIVE_INFINITY)).toThrow(VerdxInputError)
    expect(() => solToLamports("1" as unknown as number)).toThrow(VerdxInputError)
  })

  it("refuses an amount past the range a number holds exactly", () => {
    // 10 billion SOL is 1e19 lamports. Rounding it silently would sign for a
    // different figure than the caller wrote.
    expect(() => solToLamports(1e10)).toThrow(/bigint in lamports/)
  })

  it("round trips through lamportsToSol at ordinary sizes", () => {
    expect(lamportsToSol(solToLamports(2.5))).toBe(2.5)
    expect(lamportsToSol(0n)).toBe(0)
  })
})

describe("unconfiguredChain", () => {
  it("refuses every write with an actionable ChainNotConfiguredError", async () => {
    const chain = unconfiguredChain()
    expect(chain.kind).toBe("unconfigured")
    expect(chain.programId).toBeNull()
    expect(chain.payer).toBeNull()

    let caught: unknown
    try {
      await chain.fileDocket({
        evidenceHash: "b".repeat(64),
        criteriaHash: "c".repeat(64),
        depositLamports: 0n,
        disputeClass: "escrow",
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ChainNotConfiguredError)
    const message = (caught as ChainNotConfiguredError).message
    expect(message).toContain("nothing was sent to any cluster")
    expect(message).toContain("VERDX_PROGRAM_ID")
    expect(message).toContain("needs no chain adapter and no wallet")
    expect((caught as ChainNotConfiguredError).code).toBe("chain_not_configured")
  })

  it("appends the supplied reason so the caller is not left guessing", async () => {
    const chain = unconfiguredChain("VERDX_KEYPAIR was not set.")
    await expect(chain.fileAppeal({ docketId: 1n, depositLamports: 0n, reason: "r" })).rejects
      .toThrow(/VERDX_KEYPAIR was not set\./)
  })

  it("omits fetchDocketState rather than stubbing it to null", () => {
    // Null would read as "the program has no such docket". There is no program
    // here to make that claim about, so callers feature-detect instead.
    expect(unconfiguredChain().fetchDocketState).toBeUndefined()
  })
})

describe("createVerdx with no chain adapter", () => {
  it("builds without a wallet and rejects a filing rather than inventing a receipt", async () => {
    const client = createVerdx({ baseUrl: BASE, fetch: forbiddenFetch() })
    expect(client.chain.kind).toBe("unconfigured")
    expect(client.baseUrl).toBe(BASE)

    const handle = client.docket({ evidence: evidenceInput(), criteria: "deliver by the 5th" })
    await expect(handle.filing).rejects.toBeInstanceOf(ChainNotConfiguredError)
    await expect(handle).rejects.toBeInstanceOf(ChainNotConfiguredError)
  })

  it("rejects an appeal with no chain behind it", async () => {
    const client = createVerdx({ baseUrl: BASE, fetch: forbiddenFetch() })
    await expect(
      client.appeal({ docket: "NV-01-000123", reason: "the delivery log was not read" }),
    ).rejects.toBeInstanceOf(ChainNotConfiguredError)
  })
})

describe("appeal input", () => {
  it("needs a reason, and a blank one does not count", async () => {
    const client = createVerdx({ baseUrl: BASE, fetch: forbiddenFetch(), chain: stubChain() })
    await expect(client.appeal({ docket: 1n, reason: "   " })).rejects.toBeInstanceOf(
      VerdxInputError,
    )
  })

  it("refuses a docket reference that is neither a case code nor an id", async () => {
    const client = createVerdx({ baseUrl: BASE, fetch: forbiddenFetch(), chain: stubChain() })
    await expect(client.appeal({ docket: "case 123", reason: "r" })).rejects.toThrow(
      /neither a case code nor a docket id/,
    )
    await expect(client.appeal({ docket: -1n, reason: "r" })).rejects.toBeInstanceOf(
      VerdxInputError,
    )
  })
})

describe("docket()", () => {
  it("validates the evidence before anything is signed for", async () => {
    const chain = stubChain()
    const client = createVerdx({ baseUrl: BASE, fetch: forbiddenFetch(), chain })
    const handle = client.docket({
      evidence: { ...evidenceInput(), items: [] },
      criteria: "deliver by the 5th",
    })
    await expect(handle).rejects.toBeInstanceOf(VerdxInputError)
    expect(chain.filings).toHaveLength(0)
  })

  it("commits to the evidence and criteria before it files, and reports both", async () => {
    const chain = stubChain()
    const archive = stubArchive({ getRuling: () => Promise.resolve({ state: "found", ruling: ruling() }) })
    const client = createVerdx({ archive, chain, clock: fakeClock() })

    const events: DocketEvent[] = []
    const handle = client.docket({ evidence: evidenceInput(), criteria: "deliver by the 5th" })
    handle.on((event) => events.push(event))
    await handle

    const filed = chain.filings[0]!
    expect(filed.evidenceHash).toMatch(/^[0-9a-f]{64}$/)
    expect(filed.criteriaHash).toMatch(/^[0-9a-f]{64}$/)
    expect(filed.evidenceHash).not.toBe(filed.criteriaHash)
    expect(filed.disputeClass).toBe("other")
    expect(filed.depositLamports).toBe(0n)

    const receipt = await handle.filing
    expect(receipt.caseCode).toBe("NV-01-000123")
    expect(receipt.docketId).toBe(123n)
    expect(receipt.evidenceHash).toBe(filed.evidenceHash)
    expect(events.map((event) => event.type)).toEqual(["hashed", "filed", "sealed"])
  })

  it("converts a SOL deposit to lamports and passes a bigint through untouched", async () => {
    const chain = stubChain()
    const archive = stubArchive({ getRuling: () => Promise.resolve({ state: "found", ruling: ruling() }) })
    const client = createVerdx({ archive, chain, clock: fakeClock() })

    await client.docket({ evidence: evidenceInput(), criteria: "c", deposit: 0.25 })
    await client.docket({ evidence: evidenceInput(), criteria: "c", deposit: 7n })
    expect(chain.filings[0]!.depositLamports).toBe(250_000_000n)
    expect(chain.filings[1]!.depositLamports).toBe(7n)
  })

  it("resolves normally on Unadjudicable instead of raising it", async () => {
    const declined = ruling({
      verdict: verdict({
        kind: "Unadjudicable",
        unadjudicableReason: "InsufficientEvidence",
        key: "Unadjudicable",
      }),
      noMajority: false,
    })
    const archive = stubArchive({
      getRuling: () => Promise.resolve({ state: "found", ruling: declined }),
    })
    const client = createVerdx({ archive, chain: stubChain(), clock: fakeClock() })

    const settled = await client.docket({ evidence: evidenceInput(), criteria: "c" })
    expect(settled.verdict.kind).toBe("Unadjudicable")
    expect(settled.verdict.unadjudicableReason).toBe("InsufficientEvidence")
  })

  it("keeps polling through unsealed and unavailable rather than abandoning the case", async () => {
    // Neither is a failure. `unavailable` says nothing about whether the panel
    // sealed, and `absent` right after filing is the indexer catching up.
    let call = 0
    const archive = stubArchive({
      getRuling: () => {
        call += 1
        if (call === 1) {
          return Promise.resolve({
            state: "unsealed" as const,
            key: "NV-01-000123",
            docket: null,
            message: "unsealed",
          })
        }
        if (call === 2) {
          return Promise.resolve({ state: "unavailable" as const, message: "down" })
        }
        if (call === 3) {
          return Promise.resolve({
            state: "absent" as const,
            key: "NV-01-000123",
            message: "absent",
          })
        }
        return Promise.resolve({ state: "found" as const, ruling: ruling() })
      },
    })
    const client = createVerdx({ archive, chain: stubChain(), clock: fakeClock() })
    const events: DocketEvent[] = []
    const handle = client.docket({ evidence: evidenceInput(), criteria: "c" })
    handle.on((event) => events.push(event))

    expect((await handle).caseCode).toBe("NV-01-000123")
    expect(call).toBe(4)
    expect(events.filter((event) => event.type === "waiting")).toHaveLength(3)
  })

  it("raises SealTimeoutError carrying the docket id, because the case is still on chain", async () => {
    const archive = stubArchive({
      getRuling: () =>
        Promise.resolve({
          state: "unsealed" as const,
          key: "NV-01-000123",
          docket: null,
          message: "unsealed",
        }),
    })
    const client = createVerdx({
      archive,
      chain: stubChain(),
      clock: fakeClock(),
      poll: { maxWaitMs: 10 },
    })

    let caught: unknown
    try {
      await client.docket({ evidence: evidenceInput(), criteria: "c" })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SealTimeoutError)
    const failure = caught as SealTimeoutError
    expect(failure.docketId).toBe(123n)
    expect(failure.caseCode).toBe("NV-01-000123")
    expect(failure.waitedMs).toBe(10)
    expect(failure.code).toBe("seal_timeout")
    // The filing is not lost with the wait.
    expect(failure.message).toContain('getRuling("NV-01-000123")')
    expect(failure.message).toContain("not a decision")
    expect(isVerdxError(failure)).toBe(true)
  })

  it("still resolves the filing promise when the seal times out", async () => {
    const archive = stubArchive({
      getRuling: () =>
        Promise.resolve({
          state: "unsealed" as const,
          key: "NV-01-000123",
          docket: null,
          message: "unsealed",
        }),
    })
    const client = createVerdx({
      archive,
      chain: stubChain(),
      clock: fakeClock(),
      poll: { maxWaitMs: 10 },
    })
    const handle = client.docket({ evidence: evidenceInput(), criteria: "c" })
    await expect(handle).rejects.toBeInstanceOf(SealTimeoutError)
    // The filing confirmed before the wait ran out, so it stays confirmed.
    expect((await handle.filing).caseCode).toBe("NV-01-000123")
  })

  it("contains a listener that throws instead of failing the filing", async () => {
    const archive = stubArchive({ getRuling: () => Promise.resolve({ state: "found", ruling: ruling() }) })
    const client = createVerdx({ archive, chain: stubChain(), clock: fakeClock() })
    const handle = client.docket({ evidence: evidenceInput(), criteria: "c" })
    handle.on(() => {
      throw new Error("a typo in a progress callback")
    })
    expect((await handle).caseCode).toBe("NV-01-000123")
  })
})
