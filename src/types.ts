/**
 * Wire shapes, camelCased.
 *
 * One interface per response body the VERDX service publishes. Two rules hold
 * everywhere in this file and are not presentation preferences:
 *
 * Timestamps stay ISO 8601 strings. Parsing them into `Date` at the edge would
 * push the host's timezone into a value the archive recorded in UTC, and a
 * round trip back to the wire would no longer produce the bytes that arrived.
 *
 * Label strings stay verbatim. `ForClaimant` and `InsufficientEvidence` are the
 * on-chain spelling; case-folding or translating one would break grouping
 * against a count taken anywhere else in the system.
 *
 * Scope, stated plainly so it is not overread: VERDX rulings are produced by
 * models only, with no human review layer. They are the output of an agreed
 * arbitration tool, not a court decision and not legal advice. These types carry
 * what a panel decided and how far apart the panel was. They do not claim any
 * ruling is correct.
 */

/** Discriminator for the four verdict labels a sealed panel can produce. */
export type VerdictKind = "ForClaimant" | "ForRespondent" | "Split" | "Unadjudicable"

/** All four labels, in the fixed order every aggregate reports them in. */
export const VERDICT_KINDS: readonly VerdictKind[] = [
  "ForClaimant",
  "ForRespondent",
  "Split",
  "Unadjudicable",
]

/**
 * Why a panel declined to decide.
 *
 * Recorded as its own outcome rather than rounded into a win for one side. A
 * rising share of these is information, not noise.
 *
 * The spelling is the on-chain one, character for character as the program IDL
 * writes `UnadjudicableReason`. It was snake_case in an earlier draft of this
 * SDK; one enum spelled differently from its own chain account does not fail
 * loudly, it just stops matching, and a branch that never fires leaves no trace.
 */
export type UnadjudicableReason = "InsufficientEvidence" | "AmbiguousStandard" | "OutOfScope"

/**
 * The three reasons in the order every aggregate reports them.
 *
 * Same order as the on-chain `reason_tally` array, so a share read here lines up
 * with the slot it was counted in.
 */
export const UNADJUDICABLE_REASONS: readonly UnadjudicableReason[] = [
  "InsufficientEvidence",
  "AmbiguousStandard",
  "OutOfScope",
]

/**
 * Round number of the first ruling on a docket.
 *
 * Appeal rounds count up from here. An appeal never overwrites the ruling it
 * appealed: it seals its own ruling at its own round, and both stay readable.
 */
export const ORIGINAL_ROUND = 0

/**
 * Lifecycle of a docket.
 *
 * Only `Sealed` dockets enter the honesty-metric denominators. A docket that was
 * filed and never ruled on is not a case with no dissent; it is a case nobody has
 * looked at, and the two must not be added together.
 */
export type DocketStatus = "Filed" | "UnderReview" | "Sealed" | "Appealed" | "Dismissed"

/**
 * How one appeal round ended.
 *
 * `Affirmed` / `Modified` / `Reversed` mean a wider panel actually re-examined
 * the ruling. `DismissedUnheard` (an unfunded deposit, for example) and
 * `Withdrawn` mean it did not, and those two stay out of the reversal
 * denominator. Mixing them in would push a published reversal rate down without
 * any ruling ever being looked at again.
 */
export type AppealOutcome = "Affirmed" | "Modified" | "Reversed" | "DismissedUnheard" | "Withdrawn"

/** Outcomes that mean a wider panel actually re-examined the case. */
export const HEARD_APPEAL_OUTCOMES: readonly AppealOutcome[] = ["Affirmed", "Modified", "Reversed"]

/** Dispute tags that get completion. Any string is accepted, so a new tag needs no release. */
export const KNOWN_DISPUTE_CLASSES = [
  "escrow-delivery",
  "bounty-completion",
  "sla-breach",
  "outcome-settlement",
  "refund-claim",
  "work-quality",
  "terms-interpretation",
  "other",
] as const

export type KnownDisputeClass = (typeof KNOWN_DISPUTE_CLASSES)[number]

/** A dispute type tag. Known values get completion; any string is accepted. */
export type DisputeClass = KnownDisputeClass | (string & {})

/**
 * One outcome value.
 *
 * `claimantBps` is null everywhere except a split, because 0 is a legal split
 * meaning the whole amount stays with the respondent, and a null that meant
 * "not applicable" and a zero that meant "nothing to the claimant" would be
 * indistinguishable if both were written as 0.
 */
export interface Verdict {
  readonly kind: VerdictKind
  /** Claimant's share in basis points, 0..10000. Present only on `Split`. */
  readonly claimantBps: number | null
  /** Present only on `Unadjudicable`. Open to values a newer bench revision adds. */
  readonly unadjudicableReason: UnadjudicableReason | string | null
  /** Stable grouping form, for example `Split:6000`. See `verdictKey` in `verdict.ts`. */
  readonly key: string
}

/**
 * A rate that always travels with the sample it was computed from.
 *
 * `value` is null over an empty sample and never 0. Nothing observed and nothing
 * found are different statements, and printing 0% for both makes them identical
 * to whoever reads the header. `label` is rendered by the service so that every
 * surface prints the same number the same way; render it verbatim rather than
 * recomputing a percentage from `value`.
 */
export interface MetricRatio {
  readonly value: number | null
  readonly n: number
  readonly numerator: number
  readonly denominator: number
  readonly label: string
}

/**
 * One panel member's opinion inside a sealed ruling, including the ones that lost.
 *
 * `modelFingerprint` is a statistical attribution record, not a proof that a
 * given model produced this text. It is stored because it is useful for auditing
 * panel composition over time, not because it settles origin. `fingerprintNote`
 * is the service's own wording of that limit and travels with the field.
 */
export interface JurorOpinion {
  readonly jurorId: string
  readonly modelId: string
  readonly modelFingerprint: string
  readonly fingerprintNote: string
  readonly lens: string
  readonly verdict: Verdict
  readonly isDissent: boolean
  readonly opinionText: string
}

/**
 * A sealed decision, with everything the ruling document renders.
 *
 * `dissentingOpinions` is the subset of `opinions` outside the majority, kept
 * rather than discarded: a ruling that dropped the opinions it disagreed with
 * would publish a panel that never disagreed.
 *
 * One ruling belongs to one round of one docket. An appeal seals its own ruling
 * at its own round rather than amending this one, so `round` and `superseded`
 * are part of reading the document: quoting a superseded round as the live
 * decision is the misreading those two fields exist to prevent.
 */
export interface Ruling {
  readonly docketId: bigint
  readonly caseCode: string
  /** 0 is the original ruling. Higher rounds are appeal rulings, each sealed in its own right. */
  readonly round: number
  /** True when a later round has since ruled. Superseded is not withdrawn -- the document stands. */
  readonly superseded: boolean
  readonly verdict: Verdict
  /**
   * True when the panel never converged: a tie, or no outcome holding a majority.
   *
   * Only meaningful on `Unadjudicable`, where it separates a panel that agreed
   * the case cannot be decided -- a finding about the dispute -- from a panel
   * that failed to agree at all, which is a failure of the panel.
   */
  readonly noMajority: boolean
  readonly sealedAt: string
  readonly sealedSlot: number | null
  readonly sealSignature: string | null
  readonly rulingTextHash: string
  readonly rulingText: string
  readonly rationaleSummary: string
  /** Commitment over the evidence bundle, published before the panel ran. */
  readonly evidenceHash: string
  readonly criteriaHash: string
  readonly benchRevisionId: string | null
  readonly panelSize: number
  readonly dissentCount: number
  /** Majority share of the panel in basis points, floored. */
  readonly consensusBps: number
  readonly unanimous: boolean
  /** True when the evidence bundle tripped injection detection and its weight was reduced. */
  readonly injectionFlagged: boolean
  readonly injectionNote: string
  /**
   * The service's own statement of where the two fields above come from.
   *
   * They are produced by the judging runtime, not by the program, and the
   * on-chain ruling account carries no such flag. Render this beside them
   * rather than letting the flag read as something the chain recorded.
   */
  readonly injectionSourceNote: string
  readonly opinions: readonly JurorOpinion[]
  readonly dissentingOpinions: readonly JurorOpinion[]
  readonly scopeNote: string
  /** Service-owned copy: a sealed ruling is not editable, so the only route on is an appeal. */
  readonly sealNote: string
  /** Service-owned copy: panel composition is committed on chain before any model is called. */
  readonly precommitNote: string
}

/**
 * One appeal round on a docket.
 *
 * `heard` and `reversed` are reported separately, always. An appeal dismissed
 * for an unfunded deposit was never re-examined by anyone, and counting it as a
 * heard appeal that upheld the ruling would lower the published reversal rate
 * for free.
 */
export interface AppealRound {
  readonly round: number
  readonly outcome: AppealOutcome
  /** True only when a wider panel actually re-examined the ruling. */
  readonly heard: boolean
  /** True only when the outcome value changed. A reworded rationale is `Modified`. */
  readonly reversed: boolean
  readonly depositLamports: bigint
  readonly panelSize: number
  readonly benchRevisionId: string | null
  readonly resultingVerdict: Verdict | null
  readonly filedAt: string
  readonly decidedAt: string | null
}

/** A single docket, with everything the ruling document needs. */
export interface Docket {
  readonly docketId: bigint
  readonly caseCode: string
  readonly status: DocketStatus
  readonly disputeClass: DisputeClass
  readonly evidenceHash: string
  readonly criteriaHash: string
  readonly criteriaText: string
  readonly depositLamports: bigint
  readonly claimant: string | null
  readonly respondent: string | null
  readonly filedAt: string
  readonly filedSlot: number | null
  readonly filedSignature: string | null
  /**
   * The ruling in force -- the highest round sealed. Null while unsealed, which
   * is not an empty ruling.
   *
   * Read its `round` before quoting it. On an appealed docket this is not the
   * original decision.
   */
  readonly ruling: Ruling | null
  /**
   * Every round, oldest first. `rulings[0]` is the original decision and the
   * last entry is the one in force.
   *
   * Earlier rounds are marked `superseded` and kept in full, so a reader can see
   * what this bench published at the time rather than only what replaced it.
   */
  readonly rulings: readonly Ruling[]
  /** How many rounds this docket has sealed. More than one means an appeal was heard. */
  readonly rulingsSealed: number
  readonly appeals: readonly AppealRound[]
  /** Docket ids this ruling cites. */
  readonly cites: readonly bigint[]
  /** Docket ids that cite this ruling. */
  readonly citedBy: readonly bigint[]
  /** Filing to the FIRST seal. An appeal heard later is a separate event and is not added in. */
  readonly timeToSealSeconds: number | null
  readonly scopeNote: string
  /** Service-owned copy: a sealed ruling is not editable, so the only route on is an appeal. */
  readonly sealNote: string
}

/** List row. Enough to render a table without a second request. */
export interface DocketSummary {
  readonly docketId: bigint
  readonly caseCode: string
  readonly status: DocketStatus
  readonly disputeClass: DisputeClass
  readonly depositLamports: bigint
  readonly filedAt: string
  readonly sealedAt: string | null
  /** Outcome of the round in force, not of the original round. */
  readonly verdict: Verdict | null
  /** Round the verdict above comes from. Null while unsealed. */
  readonly round: number | null
  /** How many rounds this docket has sealed. More than one means an appeal was heard. */
  readonly rulingsSealed: number
  readonly panelSize: number | null
  readonly dissentCount: number | null
  /** Null when the docket is not sealed -- unknown, not false. */
  readonly hasDissent: boolean | null
  readonly appealsFiled: number
  readonly appealsHeard: number
  readonly reversedOnAppeal: boolean
  readonly citationCount: number
}

/**
 * Where a page sits in the walk.
 *
 * The list endpoints page by cursor rather than by offset, because an offset
 * re-reads from the top on every page and a row inserted while the indexer is
 * writing shifts every later page by one, which both skips rows and repeats them.
 */
export interface PageInfo {
  readonly returned: number
  readonly limit: number
  readonly hasMore: boolean
  /** Pass as the next request's cursor. Null at the end of the walk. */
  readonly nextCursor: string | null
}

/** A cursor-paginated list of dockets. */
export interface DocketPage {
  readonly items: readonly DocketSummary[]
  readonly page: PageInfo
  readonly archiveAvailable: boolean
}

/** One ruling matched by a search. */
export interface SearchHit {
  readonly docketId: bigint
  readonly caseCode: string
  readonly verdict: Verdict
  readonly disputeClass: DisputeClass
  readonly sealedAt: string
  readonly rationaleSummary: string
  readonly panelSize: number
  readonly dissentCount: number
  readonly consensusBps: number
  readonly citationCount: number
  /**
   * Round this outcome comes from. 0 is the original hearing.
   *
   * Search returns the round in force, so a hit with `round > 0` is a case whose
   * original ruling was appealed and re-decided.
   */
  readonly round: number
  /** Lexical score. Zero on a purely structural query. */
  readonly score: number
  readonly normalizedScore: number
  readonly matchedTerms: readonly string[]
  /** Filing party's account address, as the indexer read it on chain. */
  readonly claimant: string | null
  readonly respondent: string | null
  /**
   * Which side the searched address sat on in this case: `claimant`,
   * `respondent` or `both`. Null when the search carried no address filter.
   *
   * It says where the address sat, not what kind of account it is -- base58 does
   * not distinguish a wallet from a program.
   */
  readonly matchedAddressRole: string | null
}

/**
 * Result of a precedent search.
 *
 * `scanned` travels next to `matched` and is the field that separates two
 * answers which otherwise print identically: zero hits from an empty archive,
 * and zero hits from a search that examined thousands of rulings. A `scanned` of
 * 0 means an empty archive, never a clean search.
 */
export interface SearchResult {
  readonly hits: readonly SearchHit[]
  readonly scanned: number
  readonly matched: number
  readonly returned: number
  readonly queryTerms: readonly string[]
  /** True when a text query was actually scored. */
  readonly lexical: boolean
  readonly sort: string
  readonly backend: string
  /**
   * Account address the search was filtered by, echoed back. Null when none was
   * given.
   *
   * A malformed address is rejected with a 400 rather than answered with zero
   * hits: "that is not an address" and "no case involves it" are different
   * answers and must not print the same way.
   */
  readonly address: string | null
  /** Side the address filter looked at: `any`, `claimant` or `respondent`. */
  readonly addressRole: string | null
  /**
   * Dockets this address is a party to that no panel has sealed yet. Null when
   * no address was given -- never 0 for "not asked".
   *
   * This search reads sealed rulings only. Without this count, a party whose
   * cases are all still pending reads an empty result as having no cases at all,
   * so a client that has an address should render it whenever it is above zero.
   */
  readonly unsealedDocketsForAddress: number | null
  readonly archiveAvailable: boolean
}

/**
 * How one seat has ruled across the archive.
 *
 * Published because model choice is itself a procedural decision. A seat that
 * finds for the claimant far more often than the rest of the panel is not
 * obviously wrong, but the difference belongs in the open.
 */
export interface ModelVerdictTendency {
  readonly kind: VerdictKind
  readonly count: number
  readonly share: MetricRatio
}

/** One seat on the current panel. */
export interface BenchSeat {
  readonly jurorId: string
  readonly modelId: string
  readonly lens: string
  readonly votesCast: number
  readonly minorityVotes: number
  readonly minorityRate: MetricRatio
  readonly verdictTendency: readonly ModelVerdictTendency[]
}

/**
 * One recorded composition of the panel.
 *
 * The same procedure run by a different set of models produces materially
 * different outcomes, so which models sat on a case is part of the record of
 * that case, and a change of composition gets a revision id the way a case gets
 * a case number.
 */
export interface BenchRevision {
  /** Case-number style, for example `NV-01-r3`. */
  readonly revisionId: string
  readonly modelIds: readonly string[]
  readonly promptTemplateHash: string
  readonly panelSize: number
  readonly activatedAt: string
  /**
   * When this revision stopped being in force: the instant the next one
   * activated. Null on the revision currently in force.
   *
   * Derived by the service rather than stored, so the timeline is contiguous by
   * construction and cannot develop a gap or an overlap.
   */
  readonly retiredAt: string | null
  /** Revision that replaced this one. Null on the current revision. */
  readonly supersededBy: string | null
  readonly active: boolean
  readonly rulingsSealed: number
  readonly note: string
}

/**
 * Current panel, revision history and per-seat behaviour.
 *
 * `panelNote` and `reexaminationNote` are written by the service and are the
 * limits it publishes about itself. Render them verbatim; a client that
 * paraphrased them would be restating a disclosure it does not own.
 */
export interface BenchStats {
  readonly currentRevision: BenchRevision | null
  readonly revisions: readonly BenchRevision[]
  readonly seats: readonly BenchSeat[]
  readonly panelSize: number
  /** Distinct vendor prefixes among the seats. Versions inside one family add little separation. */
  readonly distinctModelFamilies: number
  readonly sealedCases: number
  readonly panelNote: string
  readonly reexaminationNote: string
  readonly archiveAvailable: boolean
  readonly computedAt: string
}

/** One pair in the agreement matrix. */
export interface AgreementCell {
  readonly a: string
  readonly b: string
  /** Sittings where both seats reached the same outcome value, over sittings where both voted. */
  readonly agreement: MetricRatio
  /**
   * Panel sittings the pair shared. A sitting is one (docket, round), so a case
   * appealed and re-heard by both seats contributes more than one.
   */
  readonly coRuledCases: number
  /**
   * The server's judgement that this pair is one seat, not two.
   *
   * True when the pair agrees at or above `collapseThreshold` across at least
   * `collapseMinSample` shared sittings. Render this flag; do not re-derive it
   * from `agreement.value`. The service owns both bars and can move either, and
   * a client that compares numbers itself flags pairs the service did not --
   * hardest on a young archive, where the sample is smallest and the minimum
   * sample is the only thing holding the flag back.
   */
  readonly functionallyOneSeat: boolean
}

/**
 * Pairwise agreement across panel members.
 *
 * This measures whether the seats are separate at all, which is more fundamental
 * than how far apart they landed on any one case. A pair that agrees above a high
 * threshold across a meaningful sample is functionally one seat, and counting it
 * twice overstates the size of the panel. The diagonal is not carried: a seat
 * agreeing with itself is not a measurement.
 */
export interface AgreementMatrix {
  readonly models: readonly string[]
  readonly cells: readonly AgreementCell[]
  readonly nModels: number
  /** Distinct sealed cases the matrix was built from. */
  readonly sampleCases: number
  /**
   * Panel sittings the matrix was built from, counting each appeal round
   * separately. This, not `sampleCases`, is what the per-cell samples add up
   * against.
   */
  readonly sampleSittings: number
  /**
   * Most-agreeing pair among those with at least `collapseMinSample` shared
   * sittings. Null when no pair shares a sitting.
   *
   * Falls back to the best small-sample pair only when none qualifies, and says
   * so through `highestPairMeetsMinSample`.
   */
  readonly highestPair: AgreementCell | null
  /**
   * False when `highestPair` had to be taken from pairs too small to mean
   * anything. Read it before quoting that pair: 100 percent agreement over four
   * sittings is not a finding about the panel.
   */
  readonly highestPairMeetsMinSample: boolean
  /** Agreement at or above which the service flags a pair as one seat. */
  readonly collapseThreshold: number
  /**
   * Shared sittings a pair needs before the flag can be raised at all.
   *
   * Two seats that agreed on all three cases they shared score 100 percent and
   * have shown nothing. Flagging them would make a small archive look less
   * separate than it has been measured to be.
   */
  readonly collapseMinSample: number
  /** Pairs that cleared both bars, highest agreement first. Empty is a result, not a gap. */
  readonly collapsedPairs: readonly AgreementCell[]
  readonly collapsedPairCount: number
  /**
   * Seats left once each flagged pair is counted once. Null when no seat has
   * ruled yet -- print that as unknown, never as 0.
   *
   * A floor on how much separation the panel has shown, not a claim about how
   * much it has: unflagged pairs may still be correlated below the threshold.
   */
  readonly effectiveSeats: number | null
  /** Service-owned copy explaining why the minimum sample exists. Render verbatim. */
  readonly collapseSampleNote: string
  readonly interpretation: string
  readonly archiveAvailable: boolean
  readonly computedAt: string
  readonly cached: boolean
}

/**
 * Minority votes attributed to one model.
 *
 * Published because a total hides a concentration: an aggregate of 20% looks the
 * same whether every seat contributes evenly or one seat produces all of it, and
 * only the second case is a composition problem.
 */
export interface ModelMinorityShare {
  readonly modelId: string
  readonly jurorId: string | null
  readonly votes: number
  readonly minorityVotes: number
  readonly minorityRate: MetricRatio
}

/** Disagreement inside one round, across every case that reached it. */
export interface RoundDissent {
  /** 0 is the original ruling; higher rounds are appeals. */
  readonly round: number
  readonly rate: MetricRatio
  readonly rulingsSealed: number
}

/**
 * Case-level disagreement, measured on the original ruling of each case.
 *
 * Never published without `interpretation`. A low disagreement rate is not an
 * achievement: independently prompted, separately operated models still share
 * training data and failure modes, so an unusually low rate is evidence the
 * panel is not made of separate opinions.
 *
 * The headline rate uses each case's FIRST sealed ruling, because every sealed
 * case has one and because scoring the round in force instead would let an
 * appeal to a wider panel erase the disagreement the original panel had.
 */
export interface DissentMetric {
  readonly rate: MetricRatio
  readonly unanimousCases: number
  readonly splitCases: number
  /** Which ruling of each case the headline rate was computed from, named by the service. */
  readonly basis: string
  /** Per-round rates, appeal rounds included, each over the rulings sealed at that round. */
  readonly byRound: readonly RoundDissent[]
  readonly interpretation: string
}

/**
 * Vote-level disagreement. A different measurement from `DissentMetric`.
 *
 * Case-level counts distinguish 3-0 from 2-1 but not 2-1 from 1-2, so the two
 * are never merged into one number. `theoreticalCeiling` is what the rate could
 * reach at the observed panel size, and the observed value means nothing without
 * it.
 */
export interface MinorityMetric {
  readonly rate: MetricRatio
  readonly theoreticalCeiling: number | null
  readonly ceilingBasisPanelSize: number | null
  readonly byModel: readonly ModelMinorityShare[]
  readonly interpretation: string
}

/**
 * Appeal volume and outcome. Both, always.
 *
 * Publishing only the reversal rate would let the number be improved by making
 * appeals expensive enough that nobody files one, which suppresses the
 * well-founded appeals too.
 */
export interface AppealMetric {
  readonly appealRate: MetricRatio
  readonly reversalRate: MetricRatio
  readonly filedRounds: number
  readonly heardRounds: number
  /** Rounds dismissed for an unfunded deposit, or withdrawn. Outside the reversal denominator. */
  readonly unheardRounds: number
  readonly affirmedRounds: number
  /** Rationale changed, outcome value unchanged. Not a reversal. */
  readonly modifiedRounds: number
  readonly reversedRounds: number
  readonly interpretation: string
}

/** How often one decline reason was given. */
export interface UnadjudicableReasonShare {
  /**
   * On-chain spelling, passed through as it arrived.
   *
   * A reason a newer bench revision added is still a reason, so this is a plain
   * string rather than the closed union: mapping an unknown value onto a known
   * one would report a decline that never happened.
   */
  readonly reason: UnadjudicableReason | string
  readonly count: number
  /** Over the cases the panel agreed were undecidable, not over every decline. */
  readonly share: MetricRatio
}

/**
 * Declined cases, split by whether the panel agreed or failed to agree.
 *
 * Two different events arrive under one verdict label. `agreedUndecidable` is a
 * panel that agreed the case cannot be decided on this evidence -- a finding
 * about the dispute, and the outcome a panel is asked to choose rather than
 * guess. `noMajority` is a panel that never converged, which is a failure of the
 * panel and not a finding about the case. Summed into one number, every
 * convergence failure would sit inside a legitimate finding and the rate would
 * read as considered restraint.
 */
export interface UnadjudicableMetric {
  /** All `Unadjudicable` outcomes, over sealed cases. */
  readonly rate: MetricRatio
  readonly agreedUndecidable: number
  readonly noMajority: number
  /** Convergence failures over sealed cases, published on its own so it cannot hide above. */
  readonly noMajorityRate: MetricRatio
  /** Reasons, over the agreed-undecidable cases only. A convergence failure has no reason to give. */
  readonly byReason: readonly UnadjudicableReasonShare[]
  readonly interpretation: string
}

/**
 * Spread of a numeric sample.
 *
 * Published next to any average, because an average hides both a local failure
 * and a lopsided sample: one very slow seal and a hundred fast ones average out
 * to something nobody experienced.
 */
export interface Distribution {
  readonly n: number
  readonly min: number | null
  readonly q1: number | null
  readonly median: number | null
  readonly q3: number | null
  readonly max: number | null
  readonly iqr: number | null
  readonly total: number
}

/** How long a docket waits between filing and seal, with the full spread beside it. */
export interface TimeToSealMetric {
  readonly medianSeconds: number | null
  readonly n: number
  readonly distribution: Distribution
}

/** How the four labels are distributed across sealed cases. */
export interface VerdictBreakdown {
  readonly kind: VerdictKind
  readonly count: number
  readonly share: MetricRatio
}

/**
 * Everything the honesty page reads.
 *
 * `sealedCases` is the denominator of the case-level rates and is reported on
 * its own, so a reader can tell an archive with no disagreement from an archive
 * with nothing in it.
 */
export interface Metrics {
  /** Distinct dockets with at least one sealed ruling. Denominator of every case-level rate. */
  readonly sealedCases: number
  /**
   * Sealed rulings, counting each appeal round separately.
   *
   * Larger than `sealedCases` once appeals have been heard, and never a
   * denominator for a case-level rate.
   */
  readonly sealedRounds: number
  readonly filedDockets: number
  readonly totalVotes: number
  readonly dissent: DissentMetric
  readonly minority: MinorityMetric
  readonly appeals: AppealMetric
  readonly unadjudicable: UnadjudicableMetric
  readonly timeToSeal: TimeToSealMetric
  /** Outcomes of the ruling IN FORCE on each case, so an overturned outcome is counted once. */
  readonly verdictBreakdown: readonly VerdictBreakdown[]
  /** How often past rulings have actually been cited, which a case count does not say. */
  readonly citationsRecorded: number
  readonly mostCited: readonly unknown[]
  /** False when no archive is reachable. Every rate is then null with n=0, not a measured zero. */
  readonly archiveAvailable: boolean
  readonly computedAt: string
  readonly cached: boolean
}

/** One citation, in either direction. */
export interface CitationEdge {
  readonly docketId: bigint
  readonly caseCode: string
  readonly verdict: Verdict | null
  readonly sealedAt: string | null
  readonly disputeClass: DisputeClass
  readonly note: string
}

/** Citations in and out of one ruling. */
export interface CitationGraph {
  readonly docketId: bigint
  readonly caseCode: string
  readonly cites: readonly CitationEdge[]
  readonly citedBy: readonly CitationEdge[]
  readonly citesCount: number
  readonly citedByCount: number
  readonly archiveAvailable: boolean
}

/** State of one dependency the service needs to answer a read. */
export interface DependencyState {
  readonly connected: boolean
  readonly detail: string | null
  readonly backend: string | null
}

/**
 * Service health.
 *
 * `degraded` is its own status rather than a failure, so a caller can tell a
 * service that is up with a cold cache from one that is not answering at all.
 */
export interface Health {
  readonly status: "ok" | "degraded"
  readonly service: string
  readonly version: string
  readonly environment: string
  readonly cluster: string
  readonly uptimeSeconds: number
  readonly database: DependencyState
  readonly cache: DependencyState
  readonly indexer: Record<string, unknown>
  readonly rpc: Record<string, unknown>
}
