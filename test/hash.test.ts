/**
 * The three properties an evidence commitment has to hold.
 *
 * A docket publishes this digest before any panel seat reads anything, so the
 * whole point is that the bundle cannot change afterwards and still match. That
 * needs: order independence (so re-sending the same material is not a change),
 * sensitivity (so a one-character edit is a change), and injectivity of the
 * encoding (so a party who controls two adjacent fields cannot move the
 * boundary between them and keep the same digest).
 */

import { describe, expect, it } from "vitest"
import { VerdxInputError } from "../src/errors.js"
import { evidenceBundle, hashCriteria, hashEvidenceBundle } from "../src/evidence.js"
import type { EvidenceBundleInput, EvidenceItem } from "../src/evidence.js"
import {
  concatBytes,
  fromHex,
  isHex64,
  lenPrefixed,
  sha256,
  sha256Hex,
  toHex,
  utf8,
} from "../src/hash.js"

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
    items: [item({ id: "a" }), item({ id: "b", content: "the log" })],
    ...overrides,
  }
}

describe("digest primitives", () => {
  it("matches the published SHA-256 of \"abc\"", async () => {
    // A known vector, so a broken Web Crypto path fails here rather than
    // showing up as two commitments that merely disagree with each other.
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )
  })

  it("produces 64 lowercase hex characters", async () => {
    const digest = await sha256Hex("anything")
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    expect(isHex64(digest)).toBe(true)
    expect((await sha256("anything")).length).toBe(32)
  })

  it("round trips bytes through hex", () => {
    const bytes = new Uint8Array([0, 1, 15, 16, 127, 128, 255])
    expect(toHex(bytes)).toBe("00010f107f80ff")
    expect(Array.from(fromHex(toHex(bytes)))).toEqual(Array.from(bytes))
  })

  it("accepts uppercase hex, because a digest copied by hand is the same digest", () => {
    expect(Array.from(fromHex("AbCd"))).toEqual([0xab, 0xcd])
    expect(isHex64("A".repeat(64))).toBe(true)
  })

  it("rejects malformed hex instead of quietly decoding to other bytes", () => {
    expect(() => fromHex("abc")).toThrow(VerdxInputError)
    expect(() => fromHex("zz")).toThrow(VerdxInputError)
    expect(isHex64("a".repeat(63))).toBe(false)
    expect(isHex64("a".repeat(65))).toBe(false)
  })
})

describe("lenPrefixed is injective where plain concatenation is not", () => {
  it("keeps \"a\"+\"bc\" and \"ab\"+\"c\" apart", () => {
    const split = lenPrefixed("a", "bc")
    const moved = lenPrefixed("ab", "c")
    expect(toHex(split)).not.toBe(toHex(moved))
  })

  it("shows that the same two field lists do collide under plain concatenation", () => {
    // The control. Without this line the test above could pass against an
    // encoder that was never at risk, and would prove nothing about the fix.
    const split = concatBytes(utf8("a"), utf8("bc"))
    const moved = concatBytes(utf8("ab"), utf8("c"))
    expect(toHex(split)).toBe(toHex(moved))
  })

  it("writes a 4-byte big-endian length in front of every part", () => {
    const encoded = lenPrefixed("hi", "")
    expect(Array.from(encoded)).toEqual([0, 0, 0, 2, 0x68, 0x69, 0, 0, 0, 0])
  })

  it("separates a part list from the single string of its concatenation", () => {
    expect(toHex(lenPrefixed("abc"))).not.toBe(toHex(lenPrefixed("a", "b", "c")))
  })
})

describe("hashEvidenceBundle", () => {
  it("ignores the order the caller listed the entries in", async () => {
    const forward = await hashEvidenceBundle(
      bundle({ items: [item({ id: "a" }), item({ id: "b", content: "the log" })] }),
    )
    const reversed = await hashEvidenceBundle(
      bundle({ items: [item({ id: "b", content: "the log" }), item({ id: "a" })] }),
    )
    expect(reversed).toBe(forward)
  })

  it("changes when one character of one entry changes", async () => {
    const before = await hashEvidenceBundle(bundle())
    const after = await hashEvidenceBundle(
      bundle({ items: [item({ id: "a" }), item({ id: "b", content: "the Log" })] }),
    )
    expect(after).not.toBe(before)
  })

  it("changes when an entry id changes, even with identical content", async () => {
    const before = await hashEvidenceBundle(bundle({ items: [item({ id: "a" })] }))
    const after = await hashEvidenceBundle(bundle({ items: [item({ id: "z" })] }))
    expect(after).not.toBe(before)
  })

  it("cannot be matched by moving a boundary between two adjacent fields", async () => {
    const split = await hashEvidenceBundle(
      bundle({ claim: "a", respondentPosition: "bc", items: [item()] }),
    )
    const moved = await hashEvidenceBundle(
      bundle({ claim: "ab", respondentPosition: "c", items: [item()] }),
    )
    expect(moved).not.toBe(split)
  })

  it("cannot be matched by moving a boundary between two adjacent entries", async () => {
    const split = await hashEvidenceBundle(
      bundle({ items: [item({ id: "e1", content: "a" }), item({ id: "e2", content: "bc" })] }),
    )
    const moved = await hashEvidenceBundle(
      bundle({ items: [item({ id: "e1", content: "ab" }), item({ id: "e2", content: "c" })] }),
    )
    expect(moved).not.toBe(split)
  })

  it("accepts an already normalised bundle and answers identically", async () => {
    const input = bundle()
    expect(await hashEvidenceBundle(evidenceBundle(input))).toBe(await hashEvidenceBundle(input))
  })

  it("refuses to commit to an invalid bundle", async () => {
    await expect(hashEvidenceBundle(bundle({ items: [] }))).rejects.toBeInstanceOf(VerdxInputError)
  })

  it("separates a bundle with an extra empty entry from the shorter one", async () => {
    const one = await hashEvidenceBundle(bundle({ items: [item({ id: "a" })] }))
    const two = await hashEvidenceBundle(
      bundle({ items: [item({ id: "a" }), item({ id: "b", content: " " })] }),
    )
    expect(two).not.toBe(one)
  })
})

describe("hashCriteria", () => {
  it("is domain separated from a bare digest of the same text", async () => {
    // Without the tag, a criteria hash and some other hash over the same bytes
    // would be the same value, and one commitment could stand in for the other.
    expect(await hashCriteria("deliver by the 5th")).not.toBe(
      await sha256Hex(lenPrefixed("deliver by the 5th")),
    )
  })

  it("hashes empty criteria rather than rejecting them", async () => {
    expect(await hashCriteria("")).toMatch(/^[0-9a-f]{64}$/)
  })

  it("is deterministic and sensitive to a single character", async () => {
    expect(await hashCriteria("deliver by the 5th")).toBe(await hashCriteria("deliver by the 5th"))
    expect(await hashCriteria("deliver by the 5th")).not.toBe(
      await hashCriteria("deliver by the 6th"),
    )
  })
})
