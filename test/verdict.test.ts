/**
 * Verdict values and the case code.
 *
 * Two things are load bearing here. `verdictKey` is the reversal test: a split
 * carries its division, so a moved boundary reads as a different outcome and a
 * reworded rationale does not. And `formatCaseCode` never shortens an id --
 * a truncated code names a different case, which is worse than a wide column.
 */

import { describe, expect, it } from "vitest"
import { VerdxInputError } from "../src/errors.js"
import type { AppealOutcome, Verdict, VerdictKind } from "../src/types.js"
import { UNADJUDICABLE_REASONS, VERDICT_KINDS } from "../src/types.js"
import {
  CASE_CODE_PREFIX,
  appealWasHeard,
  describeReason,
  describeVerdict,
  formatCaseCode,
  isUnadjudicable,
  isValidBps,
  parseCaseCode,
  verdictKey,
  verdictsEqual,
} from "../src/verdict.js"

function verdict(kind: VerdictKind, overrides: Partial<Verdict> = {}): Verdict {
  return {
    kind,
    claimantBps: null,
    unadjudicableReason: null,
    key: kind,
    ...overrides,
  }
}

describe("the four labels", () => {
  it("is exactly the on-chain vocabulary, in the on-chain spelling", () => {
    expect(VERDICT_KINDS).toEqual(["ForClaimant", "ForRespondent", "Split", "Unadjudicable"])
    expect(UNADJUDICABLE_REASONS).toEqual([
      "InsufficientEvidence",
      "AmbiguousStandard",
      "OutOfScope",
    ])
  })

  it("treats Unadjudicable as an outcome, not a failure", () => {
    expect(isUnadjudicable(verdict("Unadjudicable"))).toBe(true)
    expect(isUnadjudicable(verdict("ForClaimant"))).toBe(false)
    expect(verdictKey(verdict("Unadjudicable"))).toBe("Unadjudicable")
  })
})

describe("verdictKey", () => {
  it("carries the division on a split, because two shares are two outcomes", () => {
    expect(verdictKey(verdict("Split", { claimantBps: 6000 }))).toBe("Split:6000")
    expect(verdictKey(verdict("Split", { claimantBps: 4000 }))).toBe("Split:4000")
  })

  it("keeps Split:0 and Split:10000 apart, and both apart from the bare labels", () => {
    expect(verdictKey(verdict("Split", { claimantBps: 0 }))).toBe("Split:0")
    expect(verdictKey(verdict("Split", { claimantBps: 10000 }))).toBe("Split:10000")
    expect(verdictKey(verdict("ForRespondent"))).toBe("ForRespondent")
  })

  it("gives a split with no recorded share its own key rather than the bare label", () => {
    // Malformed data. Folding it into the tally of real splits would make it
    // impossible to notice that it is there.
    expect(verdictKey(verdict("Split"))).toBe("Split:null")
  })

  it("is derived from the fields, not read back from the key the wire carried", () => {
    const mislabelled = verdict("Split", { claimantBps: 6000, key: "ForClaimant" })
    expect(verdictKey(mislabelled)).toBe("Split:6000")
  })

  it("ignores the reason, so a decline is one group however it was explained", () => {
    const a = verdict("Unadjudicable", { unadjudicableReason: "InsufficientEvidence" })
    const b = verdict("Unadjudicable", { unadjudicableReason: "OutOfScope" })
    expect(verdictKey(a)).toBe(verdictKey(b))
  })
})

describe("verdictsEqual", () => {
  it("says a reworded rationale is not a reversal", () => {
    const before = verdict("ForClaimant")
    const after = verdict("ForClaimant", { key: "something else the service wrote" })
    expect(verdictsEqual(before, after)).toBe(true)
  })

  it("says a moved split boundary is a reversal", () => {
    expect(
      verdictsEqual(
        verdict("Split", { claimantBps: 6000 }),
        verdict("Split", { claimantBps: 5999 }),
      ),
    ).toBe(false)
  })

  it("says a changed label is a reversal", () => {
    expect(verdictsEqual(verdict("ForClaimant"), verdict("ForRespondent"))).toBe(false)
  })
})

describe("isValidBps", () => {
  it("accepts the closed range 0..10000 and nothing else", () => {
    expect(isValidBps(0)).toBe(true)
    expect(isValidBps(10000)).toBe(true)
    expect(isValidBps(-1)).toBe(false)
    expect(isValidBps(10001)).toBe(false)
    expect(isValidBps(6000.5)).toBe(false)
    expect(isValidBps(Number.NaN)).toBe(false)
  })
})

describe("describeVerdict", () => {
  it("restates the outcome and nothing more", () => {
    expect(describeVerdict(verdict("ForClaimant"))).toBe("For claimant")
    expect(describeVerdict(verdict("ForRespondent"))).toBe("For respondent")
    expect(describeVerdict(verdict("Split", { claimantBps: 6000 }))).toBe(
      "Split -- claimant 6000 bps / respondent 4000 bps",
    )
  })

  it("says a split share is missing rather than printing a share nobody recorded", () => {
    expect(describeVerdict(verdict("Split"))).toBe("Split -- claimant share not recorded")
    expect(describeVerdict(verdict("Split", { claimantBps: 10001 }))).toBe(
      "Split -- claimant share not recorded",
    )
  })

  it("renders a decline with its reason, and without one when none was given", () => {
    expect(
      describeVerdict(verdict("Unadjudicable", { unadjudicableReason: "InsufficientEvidence" })),
    ).toBe("Unadjudicable -- insufficient evidence")
    expect(describeVerdict(verdict("Unadjudicable"))).toBe("Unadjudicable")
  })

  it("prints a label from a newer bench revision as it arrived", () => {
    const future = verdict("Withdrawn" as VerdictKind)
    expect(describeVerdict(future)).toBe("Withdrawn")
  })
})

describe("describeReason", () => {
  it("reshapes the three known reasons mechanically", () => {
    expect(describeReason("InsufficientEvidence")).toBe("insufficient evidence")
    expect(describeReason("AmbiguousStandard")).toBe("ambiguous standard")
    expect(describeReason("OutOfScope")).toBe("out of scope")
  })

  it("lands the older snake_case spelling on the same output", () => {
    expect(describeReason("insufficient_evidence")).toBe(describeReason("InsufficientEvidence"))
  })

  it("passes an unfamiliar reason through rather than flattening it onto a known one", () => {
    expect(describeReason("SomeReasonAddedLater")).toBe("some reason added later")
    expect(describeReason("a whole sentence somebody wrote")).toBe(
      "a whole sentence somebody wrote",
    )
  })

  it("answers with an empty string for no reason at all", () => {
    expect(describeReason(null)).toBe("")
    expect(describeReason("   ")).toBe("")
  })
})

describe("appealWasHeard", () => {
  it("counts only the rounds a wider panel actually re-examined", () => {
    const heard: AppealOutcome[] = ["Affirmed", "Modified", "Reversed"]
    const unheard: AppealOutcome[] = ["DismissedUnheard", "Withdrawn"]
    for (const outcome of heard) expect(appealWasHeard(outcome)).toBe(true)
    for (const outcome of unheard) expect(appealWasHeard(outcome)).toBe(false)
  })
})

describe("formatCaseCode and parseCaseCode", () => {
  it("pads to six digits under the NV-01 prefix", () => {
    expect(CASE_CODE_PREFIX).toBe("NV-01")
    expect(formatCaseCode(123)).toBe("NV-01-000123")
    expect(formatCaseCode(0)).toBe("NV-01-000000")
    expect(formatCaseCode(999999)).toBe("NV-01-999999")
  })

  it("prints an id past six digits in full instead of truncating it", () => {
    // A truncated code names a different case, so the column gets wider.
    expect(formatCaseCode(1000000)).toBe("NV-01-1000000")
    expect(formatCaseCode(1234567890n)).toBe("NV-01-1234567890")
  })

  it("round trips every id, including ones past Number.MAX_SAFE_INTEGER", () => {
    const ids = [0n, 1n, 123n, 999999n, 1000000n, 2n ** 53n, 2n ** 64n - 1n]
    for (const id of ids) {
      expect(parseCaseCode(formatCaseCode(id))).toBe(id)
    }
  })

  it("reads a bare docket id, a padded code and a code typed in the wrong case", () => {
    expect(parseCaseCode("123")).toBe(123n)
    expect(parseCaseCode("NV-01-000123")).toBe(123n)
    expect(parseCaseCode("nv-01-000123")).toBe(123n)
    expect(parseCaseCode("  NV-01-000123  ")).toBe(123n)
  })

  it("returns null rather than throwing on something that is not a case code", () => {
    expect(parseCaseCode("")).toBeNull()
    expect(parseCaseCode("NV-02-000123")).toBeNull()
    expect(parseCaseCode("NV-01-abc")).toBeNull()
    expect(parseCaseCode("-1")).toBeNull()
    expect(parseCaseCode("12.5")).toBeNull()
  })

  it("refuses to format an id that is not a non-negative whole number", () => {
    expect(() => formatCaseCode(-1)).toThrow(VerdxInputError)
    expect(() => formatCaseCode(-1n)).toThrow(VerdxInputError)
    expect(() => formatCaseCode(1.5)).toThrow(VerdxInputError)
    expect(() => formatCaseCode(Number.MAX_SAFE_INTEGER + 2)).toThrow(VerdxInputError)
  })
})
