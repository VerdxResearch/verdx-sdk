/**
 * Verdict values, their grouping key and the case-code form.
 *
 * The label strings are the on-chain spelling and are never case-folded,
 * translated or abbreviated here. A client that groups by `verdictKey` groups by
 * the same key the chain and the service use, which is what makes a count taken
 * in one place comparable with a count taken in another.
 *
 * Nothing in this file judges a ruling. `Unadjudicable` travels through every
 * function below as an ordinary value: a panel that declined to decide on the
 * evidence it was given has produced a result, and rounding that into a win for
 * one side would be the only dishonest option on the table.
 */

import { VerdxInputError } from "./errors.js"
import { HEARD_APPEAL_OUTCOMES } from "./types.js"
import type { AppealOutcome, UnadjudicableReason, Verdict, VerdictKind } from "./types.js"

/** Prefix carried by every VERDX case code. */
export const CASE_CODE_PREFIX = "NV-01"

/** Digits a docket id is padded to inside a case code. */
const CASE_CODE_DIGITS = 6

/**
 * Forms `parseCaseCode` accepts.
 *
 * The prefix is optional because a bare docket id is what a script holds, and the
 * match is case-insensitive because a code typed by hand rarely keeps its case.
 */
const CASE_CODE_PATTERN = new RegExp(`^(?:${CASE_CODE_PREFIX}-)?([0-9]+)$`, "i")

/** Lowest and highest legal value of a split's claimant share. */
const BPS_MIN = 0
const BPS_MAX = 10000

/**
 * Builds the grouping key from the two fields that decide it.
 *
 * A split with no recorded share keys as its own value rather than collapsing
 * into the bare label. That is malformed data, and hiding it inside the tally of
 * real splits would make it impossible to notice.
 */
function keyFor(kind: VerdictKind, claimantBps: number | null): string {
  return kind === "Split" ? `Split:${String(claimantBps)}` : kind
}

/**
 * Stable single-line form of a verdict, usable as a grouping key.
 *
 * `Split` carries its division, because two splits with different shares are two
 * different outcomes. That is the same rule the reversal test uses, so a
 * rewritten rationale never reads as a reversal and a moved boundary always does.
 *
 * Derived from `kind` and `claimantBps` rather than read back from `verdict.key`,
 * so a verdict assembled locally keys exactly like one that came off the wire.
 */
export function verdictKey(verdict: Verdict): string {
  return keyFor(verdict.kind, verdict.claimantBps)
}

/**
 * True when two verdicts are the same outcome value.
 *
 * This is the reversal test. The outcome value changed or it did not; a reworded
 * rationale is not a reversal.
 */
export function verdictsEqual(a: Verdict, b: Verdict): boolean {
  return verdictKey(a) === verdictKey(b)
}

/**
 * True when the panel declined to decide on the evidence it was given.
 *
 * A normal result, recorded as its own outcome instead of being rounded into a
 * win for one side. Render it; never treat it as a failure.
 */
export function isUnadjudicable(verdict: Verdict): boolean {
  return verdict.kind === "Unadjudicable"
}

/** True when a split's claimant share is an integer inside the legal range. */
export function isValidBps(value: number): boolean {
  return Number.isInteger(value) && value >= BPS_MIN && value <= BPS_MAX
}

/**
 * Shape a reason has to have before it is worth reshaping: one identifier-like
 * token, optionally joined by underscores or dashes. Anything with whitespace or
 * punctuation is a phrase somebody wrote, not a label, and is left alone.
 */
const REASON_TOKEN = /^[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*$/

/**
 * Renders a decline reason for a human-facing line.
 *
 * `InsufficientEvidence` becomes `insufficient evidence`. The rule is mechanical
 * -- split on the capitals, lower-case the words -- rather than a lookup table,
 * because a table has to be updated in step with the program and a stale one
 * silently prints the wrong reason. The older snake_case spelling still lands on
 * the same output, so an archive holding both forms reads as one.
 *
 * A string this build does not recognise passes through unchanged. An unfamiliar
 * reason is still a reason, and showing it is strictly better than flattening it
 * onto one of the three above.
 *
 * The two replacements use capture groups rather than lookbehind, which older
 * browser engines do not parse at all -- a syntax error in a regex literal takes
 * the whole module down, not just this function.
 */
export function describeReason(reason: UnadjudicableReason | string | null): string {
  if (reason === null || reason === undefined) return ""
  const trimmed = reason.trim()
  if (trimmed === "" || !REASON_TOKEN.test(trimmed)) return trimmed
  return trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
}

/**
 * One line a person can read, for a terminal or a table cell.
 *
 * Restates the outcome the panel recorded and nothing else. It is not a summary
 * of who was right.
 */
export function describeVerdict(verdict: Verdict): string {
  switch (verdict.kind) {
    case "ForClaimant":
      return "For claimant"
    case "ForRespondent":
      return "For respondent"
    case "Split": {
      const claimantBps = verdict.claimantBps
      if (claimantBps === null || !isValidBps(claimantBps)) {
        return "Split -- claimant share not recorded"
      }
      return `Split -- claimant ${claimantBps} bps / respondent ${BPS_MAX - claimantBps} bps`
    }
    case "Unadjudicable": {
      const reason = describeReason(verdict.unadjudicableReason)
      return reason === "" ? "Unadjudicable" : `Unadjudicable -- ${reason}`
    }
    default:
      // A label written by a newer bench revision than this build knows about.
      // Printed as it arrived rather than mapped onto one of the four above,
      // because an unfamiliar label is a much smaller problem than a wrong one.
      return String(verdict.kind)
  }
}

/**
 * True when this appeal round reached a wider panel.
 *
 * `DismissedUnheard` and `Withdrawn` mean nobody re-examined the ruling, so they
 * stay out of the reversal denominator. Counting them as affirmations would lower
 * a published reversal rate without any ruling being looked at again.
 */
export function appealWasHeard(outcome: AppealOutcome): boolean {
  return HEARD_APPEAL_OUTCOMES.includes(outcome)
}

/** Validates a docket id and returns it as the unsigned integer the chain records. */
function toDocketId(value: bigint | number): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new VerdxInputError(`Docket id ${value} is negative. Docket ids are unsigned.`)
    }
    return value
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new VerdxInputError(
      `Docket id ${value} is not a non-negative safe integer. Pass a bigint for ids past ` +
        `${Number.MAX_SAFE_INTEGER}, where a number can no longer hold every id exactly.`,
    )
  }
  return BigInt(value)
}

/**
 * Display form of a docket id, for example `NV-01-000123`.
 *
 * Ids past six digits print in full. Truncating one to hold a column width would
 * produce a code that names a different case.
 */
export function formatCaseCode(docketId: bigint | number): string {
  return `${CASE_CODE_PREFIX}-${toDocketId(docketId).toString().padStart(CASE_CODE_DIGITS, "0")}`
}

/**
 * Reads a docket id out of `NV-01-000123`, or out of a bare `123`.
 *
 * Returns null rather than throwing, because the usual caller is reading whatever
 * a person typed and wants to fall through to its own usage message.
 */
export function parseCaseCode(value: string): bigint | null {
  const match = CASE_CODE_PATTERN.exec(value.trim())
  if (match === null) return null
  return BigInt(match[1])
}
