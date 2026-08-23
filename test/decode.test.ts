/**
 * Wire decoding, and the one rule that runs through all of it: a missing
 * measurement is an error, never a zero.
 *
 * `MetricRatio` is where that rule is most visible. A rate over an empty sample
 * is `null` with `n = 0`, and it must never arrive as `0` -- nothing observed
 * and nothing found print identically and mean opposite things. The same rule
 * covers counts, flags and ids: once a substituted zero is on the wire nothing
 * downstream can tell it from a measured one.
 */

import { describe, expect, it } from "vitest"
import {
  decodeAgreementMatrix,
  decodeDocket,
  decodeHealth,
  decodeRuling,
  decodeSearchResult,
  decodeVerdict,
} from "../src/decode.js"
import { VerdxHttpError } from "../src/errors.js"
import {
  agreementCellWire,
  agreementMatrixWire,
  docketWire,
  metricRatioWire,
  rulingWire,
  verdictWire,
} from "./support/fixtures.js"

/** Builds a matrix whose one cell carries the ratio under test. */
function matrixWithRatio(ratio: Record<string, unknown>) {
  return agreementMatrixWire({ cells: [agreementCellWire({ agreement: ratio })] })
}

describe("MetricRatio", () => {
  it("keeps an empty sample as null with n = 0, never as a zero rate", () => {
    const matrix = decodeAgreementMatrix(
      matrixWithRatio(
        metricRatioWire({ value: null, n: 0, numerator: 0, denominator: 0, label: "no data" }),
      ),
    )
    const ratio = matrix.cells[0]!.agreement
    expect(ratio.value).toBeNull()
    expect(ratio.n).toBe(0)
    expect(ratio.value).not.toBe(0)
  })

  it("keeps a measured zero as zero, so the two stay distinguishable", () => {
    const matrix = decodeAgreementMatrix(
      matrixWithRatio(
        metricRatioWire({ value: 0, n: 40, numerator: 0, denominator: 40, label: "0.0% (0/40)" }),
      ),
    )
    const ratio = matrix.cells[0]!.agreement
    expect(ratio.value).toBe(0)
    expect(ratio.n).toBe(40)
  })

  it("renders the service's label verbatim instead of recomputing a percentage", () => {
    const matrix = decodeAgreementMatrix(
      matrixWithRatio(metricRatioWire({ value: 0.333333, label: "33.3% (1/3)" })),
    )
    expect(matrix.cells[0]!.agreement.label).toBe("33.3% (1/3)")
  })

  it("rejects a payload that dropped the sample size rather than reading it as 0", () => {
    const ratio = metricRatioWire()
    delete (ratio as Record<string, unknown>).n
    let caught: unknown
    try {
      decodeAgreementMatrix(matrixWithRatio(ratio))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxHttpError)
    expect((caught as VerdxHttpError).status).toBe(502)
    // The report names the field, not just the request.
    expect((caught as VerdxHttpError).message).toContain("cells[0].agreement.n")
  })

  it("keeps effectiveSeats null when no seat has ruled yet", () => {
    expect(decodeAgreementMatrix(agreementMatrixWire()).effectiveSeats).toBeNull()
    expect(decodeAgreementMatrix(agreementMatrixWire({ effective_seats: 0 })).effectiveSeats).toBe(0)
  })
})

describe("decodeVerdict", () => {
  it("keeps a Split share of 0, which means the whole amount stays with the respondent", () => {
    const decoded = decodeVerdict(verdictWire({ kind: "Split", claimant_bps: 0, key: "Split:0" }))
    expect(decoded.claimantBps).toBe(0)
    expect(decoded.claimantBps).not.toBeNull()
  })

  it("keeps an absent share null, so it cannot be read as a zero share", () => {
    expect(decodeVerdict(verdictWire()).claimantBps).toBeNull()
  })

  it("refuses a label this build does not know rather than folding it onto a known one", () => {
    expect(() => decodeVerdict(verdictWire({ kind: "MostlyForClaimant" }))).toThrow(VerdxHttpError)
  })

  it("requires the key the service wrote", () => {
    const raw = verdictWire()
    delete (raw as Record<string, unknown>).key
    expect(() => decodeVerdict(raw)).toThrow(/verdict\.key/)
  })
})

describe("decodeRuling", () => {
  it("reads a full ruling into camelCase", () => {
    const decoded = decodeRuling(rulingWire())
    expect(decoded.docketId).toBe(123n)
    expect(decoded.caseCode).toBe("NV-01-000123")
    expect(decoded.consensusBps).toBe(6666)
    expect(decoded.opinions).toHaveLength(1)
    expect(decoded.opinions[0]!.jurorId).toBe("seat-1")
  })

  it("refuses a missing dissent count rather than reporting a panel that never disagreed", () => {
    const raw = rulingWire()
    delete (raw as Record<string, unknown>).dissent_count
    expect(() => decodeRuling(raw)).toThrow(/ruling\.dissent_count/)
  })

  it("refuses a missing dissenting_opinions list, because an empty list is a claim", () => {
    const raw = rulingWire()
    delete (raw as Record<string, unknown>).dissenting_opinions
    expect(() => decodeRuling(raw)).toThrow(/ruling\.dissenting_opinions/)
  })

  it("refuses a missing round or superseded flag, which decide which ruling is in force", () => {
    const noRound = rulingWire()
    delete (noRound as Record<string, unknown>).round
    expect(() => decodeRuling(noRound)).toThrow(/ruling\.round/)

    const noSuperseded = rulingWire()
    delete (noSuperseded as Record<string, unknown>).superseded
    expect(() => decodeRuling(noSuperseded)).toThrow(/ruling\.superseded/)
  })

  it("lets server-owned prose fall back to an empty string, which asserts nothing", () => {
    const raw = rulingWire()
    delete (raw as Record<string, unknown>).rationale_summary
    delete (raw as Record<string, unknown>).scope_note
    const decoded = decodeRuling(raw)
    expect(decoded.rationaleSummary).toBe("")
    expect(decoded.scopeNote).toBe("")
  })

  it("keeps an unrecorded slot or signature null rather than inventing one", () => {
    const decoded = decodeRuling(rulingWire({ sealed_slot: null, seal_signature: null }))
    expect(decoded.sealedSlot).toBeNull()
    expect(decoded.sealSignature).toBeNull()
  })
})

describe("bigint fields", () => {
  it("accepts a decimal string, which is how large ids survive JSON", () => {
    expect(decodeDocket(docketWire({ docket_id: "18446744073709551615" })).docketId).toBe(
      18446744073709551615n,
    )
    expect(decodeDocket(docketWire()).depositLamports).toBe(1000000000n)
  })

  it("refuses a number whose digits JSON has already lost", () => {
    // 2^53 + 1 cannot be represented, so converting would produce a confident,
    // wrong docket id.
    let caught: unknown
    try {
      decodeDocket(docketWire({ docket_id: 9007199254740993 }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxHttpError)
    expect((caught as VerdxHttpError).message).toContain("digits are already lost")
  })

  it("refuses a fractional id", () => {
    expect(() => decodeDocket(docketWire({ docket_id: 1.5 }))).toThrow(/whole number/)
  })
})

describe("decodeDocket", () => {
  it("keeps a docket with no ruling at null rather than at an empty ruling", () => {
    const decoded = decodeDocket(docketWire())
    expect(decoded.ruling).toBeNull()
    expect(decoded.rulings).toEqual([])
    expect(decoded.timeToSealSeconds).toBeNull()
  })

  it("refuses a status outside the program's lifecycle", () => {
    expect(() => decodeDocket(docketWire({ status: "Pending" }))).toThrow(/docket\.status/)
  })

  it("reads a nested sealed ruling", () => {
    const decoded = decodeDocket(
      docketWire({ status: "Sealed", ruling: rulingWire(), rulings_sealed: 1 }),
    )
    expect(decoded.ruling?.caseCode).toBe("NV-01-000123")
    expect(decoded.rulingsSealed).toBe(1)
  })

  it("names the nested path when the failure is inside the ruling", () => {
    const nested = rulingWire()
    delete (nested as Record<string, unknown>).panel_size
    expect(() => decodeDocket(docketWire({ ruling: nested }))).toThrow(/docket\.ruling\.panel_size/)
  })
})

describe("decodeSearchResult", () => {
  const base = {
    hits: [],
    scanned: 0,
    matched: 0,
    returned: 0,
    query_terms: [],
    lexical: false,
    sort: "relevance",
    backend: "sql",
    address: null,
    address_role: null,
    unsealed_dockets_for_address: null,
    archive_available: true,
  }

  it("keeps unsealedDocketsForAddress null when no address was searched", () => {
    // A 0 here would confirm "this party has no cases" for a party whose cases
    // are simply all still pending.
    expect(decodeSearchResult(base).unsealedDocketsForAddress).toBeNull()
    expect(
      decodeSearchResult({ ...base, unsealed_dockets_for_address: 0 })
        .unsealedDocketsForAddress,
    ).toBe(0)
  })

  it("refuses a payload with no scanned count rather than claiming an empty archive", () => {
    const raw: Record<string, unknown> = { ...base }
    delete raw.scanned
    expect(() => decodeSearchResult(raw)).toThrow(/searchResult\.scanned/)
  })

  it("refuses a missing archive_available flag, which is what makes zero hits readable", () => {
    const raw: Record<string, unknown> = { ...base }
    delete raw.archive_available
    expect(() => decodeSearchResult(raw)).toThrow(/searchResult\.archive_available/)
  })
})

describe("decodeHealth", () => {
  const base = {
    status: "degraded",
    service: "verdx-api",
    version: "0.1.0",
    environment: "test",
    cluster: "devnet",
    uptime_seconds: 12,
    database: { connected: true, detail: null, backend: "postgres" },
    cache: { connected: false, detail: "no redis url", backend: null },
    indexer: { last_slot: 4200 },
    rpc: { endpoint: "devnet" },
  }

  it("passes the service-owned sections through untouched", () => {
    const decoded = decodeHealth(base)
    expect(decoded.status).toBe("degraded")
    expect(decoded.cache.connected).toBe(false)
    expect(decoded.cache.detail).toBe("no redis url")
    expect(decoded.indexer).toEqual({ last_slot: 4200 })
  })

  it("refuses a status outside ok and degraded", () => {
    expect(() => decodeHealth({ ...base, status: "fine" })).toThrow(/health\.status/)
  })
})

describe("failure reporting", () => {
  it("reports a non-object payload as 502 with the path", () => {
    let caught: unknown
    try {
      decodeRuling("not a ruling")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxHttpError)
    expect((caught as VerdxHttpError).status).toBe(502)
    expect((caught as VerdxHttpError).message).toContain("ruling must be an object")
  })

  it("keeps the offending payload on the error so it can be logged", () => {
    const raw = rulingWire()
    delete (raw as Record<string, unknown>).case_code
    let caught: unknown
    try {
      decodeRuling(raw)
    } catch (error) {
      caught = error
    }
    expect((caught as VerdxHttpError).body).toBe(raw)
  })
})
