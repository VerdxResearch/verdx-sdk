/**
 * Evidence validation.
 *
 * Two properties carry the weight. First, every problem is reported at once:
 * a party fixing a case file by repeated rejection learns one fault per round
 * trip and never sees how much is wrong. Second, the limits are refused at the
 * boundary rather than discovered mid-deliberation, because an oversized
 * submission is a way of deciding a case without arguing it.
 */

import { describe, expect, it } from "vitest"
import { VerdxInputError } from "../src/errors.js"
import {
  EVIDENCE_ENVELOPE_VERSION,
  EVIDENCE_LIMITS,
  evidenceBundle,
  validateEvidenceBundle,
} from "../src/evidence.js"
import type { EvidenceBundleInput, EvidenceItem } from "../src/evidence.js"

/** U+00E9, two bytes in UTF-8 and one code unit in JavaScript. */
const TWO_BYTE_CHAR = "\u00e9"

function item(overrides: Partial<EvidenceItem> = {}): EvidenceItem {
  return {
    id: "a",
    submittedBy: "claimant",
    kind: "contract",
    content: "signed on the 1st",
    ...overrides,
  }
}

function bundle(overrides: Partial<EvidenceBundleInput> = {}): EvidenceBundleInput {
  return {
    disputeQuestion: "Was the milestone delivered before the deadline?",
    claim: "It was delivered on the 3rd.",
    respondentPosition: "Nothing arrived until the 9th.",
    items: [item()],
    ...overrides,
  }
}

/** Casts a deliberately malformed literal past the compiler, the way JSON.parse does. */
function malformed(value: unknown): EvidenceBundleInput {
  return value as EvidenceBundleInput
}

describe("validateEvidenceBundle", () => {
  it("accepts a well formed bundle", () => {
    expect(validateEvidenceBundle(bundle())).toEqual([])
  })

  it("reports every problem in one pass rather than stopping at the first", () => {
    const problems = validateEvidenceBundle(
      malformed({
        claim: "   ",
        respondentPosition: 42,
        items: [
          item({ id: "bad id!" }),
          item({ id: "b", content: "" }),
          { id: "c", submittedBy: "judge", kind: "contract", content: "x" },
          item({ id: "d", kind: "bad kind!" }),
        ],
      }),
    )

    expect(problems).toHaveLength(7)
    const joined = problems.join(" | ")
    expect(joined).toContain("disputeQuestion is missing")
    expect(joined).toContain("claim is empty once trimmed")
    expect(joined).toContain("respondentPosition must be a string")
    expect(joined).toContain("items[0].id")
    expect(joined).toContain("items[1].content is empty")
    expect(joined).toContain("items[2].submittedBy")
    expect(joined).toContain("items[3].kind")
  })

  it("rejects a repeated id instead of merging the two entries", () => {
    const problems = validateEvidenceBundle(
      bundle({ items: [item({ id: "log" }), item({ id: "log", content: "different text" })] }),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("repeats an earlier id")
  })

  it("distinguishes a repeated id from two ids that only differ in case", () => {
    const problems = validateEvidenceBundle(
      bundle({ items: [item({ id: "log" }), item({ id: "Log" })] }),
    )
    expect(problems).toEqual([])
  })

  it("requires at least one entry", () => {
    const problems = validateEvidenceBundle(bundle({ items: [] }))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("at least one piece of evidence")
  })

  it("reports a non-array items list without pretending the rest was checked", () => {
    const problems = validateEvidenceBundle(malformed({ ...bundle(), items: "log" }))
    expect(problems).toEqual(["items must be an array of evidence entries"])
  })

  it("keeps the field problems it already found when items is not an array", () => {
    const problems = validateEvidenceBundle(malformed({ claim: "c", items: null }))
    expect(problems).toContain("disputeQuestion is missing")
    expect(problems).toContain("respondentPosition is missing")
    expect(problems).toContain("items must be an array of evidence entries")
  })
})

describe("EVIDENCE_LIMITS boundaries", () => {
  const many = (count: number): EvidenceItem[] =>
    Array.from({ length: count }, (_unused, index) => item({ id: `e${index}` }))

  it("accepts exactly maxItems and refuses one more", () => {
    expect(validateEvidenceBundle(bundle({ items: many(EVIDENCE_LIMITS.maxItems) }))).toEqual([])

    const over = validateEvidenceBundle(bundle({ items: many(EVIDENCE_LIMITS.maxItems + 1) }))
    expect(over).toHaveLength(1)
    expect(over[0]).toContain(`past the limit of ${EVIDENCE_LIMITS.maxItems}`)
  })

  it("accepts content of exactly maxItemBytes and refuses one byte more", () => {
    const atLimit = "x".repeat(EVIDENCE_LIMITS.maxItemBytes)
    expect(validateEvidenceBundle(bundle({ items: [item({ content: atLimit })] }))).toEqual([])

    const over = validateEvidenceBundle(bundle({ items: [item({ content: `${atLimit}x` })] }))
    expect(over).toHaveLength(1)
    expect(over[0]).toContain(`past the ${EVIDENCE_LIMITS.maxItemBytes} byte entry limit`)
  })

  it("accepts a field of exactly maxFieldBytes and refuses one byte more", () => {
    const atLimit = "x".repeat(EVIDENCE_LIMITS.maxFieldBytes)
    expect(validateEvidenceBundle(bundle({ claim: atLimit }))).toEqual([])

    const over = validateEvidenceBundle(bundle({ claim: `${atLimit}x` }))
    expect(over).toHaveLength(1)
    expect(over[0]).toContain(`past the ${EVIDENCE_LIMITS.maxFieldBytes} byte field limit`)
  })

  it("measures the field limit in UTF-8 bytes, not in code units", () => {
    // Half the ceiling in two-byte characters is exactly the ceiling in bytes,
    // and one more character is over it while the string length is still half.
    const half = EVIDENCE_LIMITS.maxFieldBytes / 2
    const atLimit = TWO_BYTE_CHAR.repeat(half)
    expect(atLimit.length).toBe(half)
    expect(validateEvidenceBundle(bundle({ claim: atLimit }))).toEqual([])

    const over = validateEvidenceBundle(bundle({ claim: `${atLimit}${TWO_BYTE_CHAR}` }))
    expect(over).toHaveLength(1)
    expect(over[0]).toContain(`is ${EVIDENCE_LIMITS.maxFieldBytes + 2} bytes`)
  })

  it("refuses a bundle over the total ceiling even when every entry is legal", () => {
    const perItem = EVIDENCE_LIMITS.maxItemBytes
    const count = Math.floor(EVIDENCE_LIMITS.maxBundleBytes / perItem) + 1
    const content = "x".repeat(perItem)
    const problems = validateEvidenceBundle(
      bundle({
        items: Array.from({ length: count }, (_unused, index) =>
          item({ id: `e${index}`, content }),
        ),
      }),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`past the ${EVIDENCE_LIMITS.maxBundleBytes} byte bundle limit`)
  })

  it("accepts an id of 64 characters and refuses 65", () => {
    expect(validateEvidenceBundle(bundle({ items: [item({ id: "i".repeat(64) })] }))).toEqual([])

    const over = validateEvidenceBundle(bundle({ items: [item({ id: "i".repeat(65) })] }))
    expect(over).toHaveLength(1)
    expect(over[0]).toContain("must be 1 to 64 characters")
  })
})

describe("evidenceBundle", () => {
  it("throws one error carrying every problem, with a counted preamble", () => {
    let caught: unknown
    try {
      evidenceBundle(malformed({ items: [] }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxInputError)
    const failure = caught as VerdxInputError
    expect(failure.code).toBe("input")
    expect(failure.message).toContain("(4 problems)")
    expect(failure.message).toContain("disputeQuestion is missing")
    expect(failure.message).toContain("at least one piece of evidence")
  })

  it("says 1 problem, not 1 problems", () => {
    expect(() => evidenceBundle(bundle({ items: [] }))).toThrow(/\(1 problem\)/)
  })

  it("sorts entries by id so submission order cannot move the commitment", () => {
    const sorted = evidenceBundle(
      bundle({ items: [item({ id: "c" }), item({ id: "a" }), item({ id: "b" })] }),
    )
    expect(sorted.items.map((entry) => entry.id)).toEqual(["a", "b", "c"])
  })

  it("drops fields the preimage does not cover instead of carrying them along", () => {
    const built = evidenceBundle(
      bundle({ items: [{ ...item(), extra: "not committed" } as unknown as EvidenceItem] }),
    )
    expect(Object.keys(built.items[0]!).sort()).toEqual(["content", "id", "kind", "submittedBy"])
  })

  it("keeps the optional entry fields when they are present", () => {
    const built = evidenceBundle(
      bundle({
        items: [item({ submittedAt: "2026-08-03T11:04Z", sourceUrl: "https://example.test/x" })],
      }),
    )
    expect(built.items[0]!.submittedAt).toBe("2026-08-03T11:04Z")
    expect(built.items[0]!.sourceUrl).toBe("https://example.test/x")
  })

  it("stamps the envelope version and defaults absent governing terms to an empty string", () => {
    const built = evidenceBundle(bundle())
    expect(built.version).toBe(EVIDENCE_ENVELOPE_VERSION)
    expect(built.governingTerms).toBe("")
  })

  it("is idempotent, so an already normalised bundle can be handed back in", () => {
    const once = evidenceBundle(bundle({ items: [item({ id: "b" }), item({ id: "a" })] }))
    expect(evidenceBundle(once)).toEqual(once)
  })
})
