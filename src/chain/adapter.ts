/**
 * The chain boundary.
 *
 * Everything the SDK needs from Solana is described here as plain data, so the
 * package itself carries no Solana dependency and the read paths keep working
 * with no wallet, no RPC url and no adapter at all. A concrete adapter lives
 * behind `@verdx/sdk/chain`; a read-only integration never loads one.
 *
 * VERDX judges disputes, it does not custody the disputed asset. The deposits
 * named here are filing bonds and panel funding, not the amount under dispute.
 */

/**
 * Said by every refusal on the write path.
 *
 * It is the part a caller most often does not know, and repeating it at the
 * point of failure is cheaper than making someone discover it from the README
 * after concluding the whole SDK needs a wallet.
 */
export const READS_NEED_NO_CHAIN =
  "Reading the archive (getRuling, searchPrecedent, getBenchStats, getAgreementMatrix) " +
  "needs no chain adapter and no wallet."

/** What the caller commits to before a panel is convened. */
export interface FileDocketRequest {
  /** Lowercase 64-character hex commitment over the evidence bundle. */
  readonly evidenceHash: string
  /** Lowercase 64-character hex commitment over the judging criteria. */
  readonly criteriaHash: string
  readonly depositLamports: bigint
  /**
   * On-chain field, not archive metadata. The program stores it on the docket
   * account and caps it at 32 UTF-8 bytes.
   */
  readonly disputeClass: string
  /**
   * Base58 address of the party bringing the claim.
   *
   * Optional because a docket is often opened before the counterparty is
   * identified. An adapter that is given neither side files the docket with the
   * filer's own key in both places -- the program stores the two addresses
   * verbatim, so that is how a self-filed docket says "not yet named".
   */
  readonly claimant?: string | null
  /** Base58 address of the party answering the claim. See `claimant`. */
  readonly respondent?: string | null
  readonly signal?: AbortSignal
}

/** Confirmed filing. Every field here came back from the cluster. */
export interface FiledDocket {
  readonly docketId: bigint
  readonly caseCode: string
  readonly signature: string
  /** Null when the adapter did not read a confirmed slot. Never a guess. */
  readonly slot: number | null
  readonly filedAt: string
}

export interface AppealRequest {
  readonly docketId: bigint
  readonly depositLamports: bigint
  /**
   * What a wider panel should re-examine.
   *
   * The `file_appeal` instruction carries the deposit and nothing else, so this
   * is not written to the chain by the deployed program revision. It is kept on
   * the request because it belongs to the filing and the archive records it;
   * an adapter that cannot carry it says so rather than dropping it silently.
   */
  readonly reason: string
  readonly signal?: AbortSignal
}

export interface FiledAppeal {
  readonly docketId: bigint
  readonly caseCode: string
  /** Round the appeal opens: `Docket.round + 1`, not the round under appeal. */
  readonly round: number
  readonly signature: string
  readonly filedAt: string
}

/**
 * Docket state as the program holds it.
 *
 * `state` keeps the on-chain spelling. The program's lifecycle is exactly
 * `Filed | UnderReview | Sealed | Appealed | Dismissed`; the open string member
 * is there so that a state a future revision adds is still reported under the
 * name the program wrote, rather than folded into a neighbouring one.
 */
export interface OnChainDocketState {
  readonly docketId: bigint
  readonly filer: string
  /** Base58 claimant. Equal to `filer` on a docket filed before a counterparty was named. */
  readonly claimant: string
  /** Base58 respondent. Equal to `filer` on a docket filed before a counterparty was named. */
  readonly respondent: string
  readonly evidenceHash: string
  readonly criteriaHash: string
  readonly disputeClass: string
  /** Everything escrowed against this case across all rounds. */
  readonly depositLamports: bigint
  /**
   * Escrow not yet assigned to a round.
   *
   * Kept separate from `depositLamports` because opening a round moves funds out
   * of it into that round's reward budget; collapsing the two would report an
   * appeal deposit as still available after it had already funded a panel.
   */
  readonly unbudgetedLamports: bigint
  readonly state: "Filed" | "UnderReview" | "Sealed" | "Appealed" | "Dismissed" | (string & {})
  /** Current round. 0 is the original hearing; 1 and up are appeals. */
  readonly currentRound: number
  /**
   * Round whose ruling is in force.
   *
   * Differs from `currentRound` while an appeal is open, and stays put when an
   * appeal is dismissed unheard -- the ruling under appeal survives a hearing
   * that never happened.
   */
  readonly sealedRound: number
  readonly appealCount: number
  /** Size of the most recently opened panel. 0 before any round has opened. */
  readonly lastPanelSize: number
}

/**
 * The one interface a chain backend has to satisfy.
 *
 * A method that cannot be backed must reject. Resolving with a made-up docket
 * id or signature would report a filing that never reached the cluster, and
 * the caller would go on to poll the archive for a case that does not exist.
 */
export interface ChainAdapter {
  /** "anchor" | "unconfigured" | whatever a custom backend calls itself. */
  readonly kind: string
  readonly programId: string | null
  readonly cluster: string
  /** Public key of the signer. Null when the adapter cannot write. */
  readonly payer: string | null
  fileDocket(request: FileDocketRequest): Promise<FiledDocket>
  fileAppeal(request: AppealRequest): Promise<FiledAppeal>
  /** Optional. Absent rather than stubbed when the backend cannot read accounts. */
  fetchDocketState?(docketId: bigint): Promise<OnChainDocketState | null>
}
