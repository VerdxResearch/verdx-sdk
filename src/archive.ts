/**
 * Read-only access to the precedent archive.
 *
 * Everything here works with no wallet, no chain adapter and no configuration
 * beyond a base url. That is deliberate: reading what a panel decided is the
 * part of VERDX that anybody should be able to do, including someone checking
 * a ruling that went against them.
 *
 * The lookups return a state rather than throwing, because the three empty
 * answers are not the same answer:
 *
 * - `absent`      the archive looked and there is no such docket
 * - `unsealed`    the docket exists and no panel has sealed it yet
 * - `unavailable` the archive could not be read, so nothing was confirmed
 *
 * Collapsing those into one branch is how a system ends up telling a user
 * their case does not exist during a database outage. Searches and lists do
 * not get the same treatment: a 503 there propagates rather than becoming zero
 * hits, because zero hits is a measurement and an outage is not.
 */

import {
  decodeAgreementMatrix,
  decodeBenchStats,
  decodeCitationGraph,
  decodeDocket,
  decodeDocketPage,
  decodeHealth,
  decodeMetrics,
  decodeRuling,
  decodeSearchResult,
} from "./decode.js"
import { ArchiveUnavailableError, NotFoundError } from "./errors.js"
import { HttpTransport } from "./http.js"
import type { HttpOptions, QueryValues, RequestOptions } from "./http.js"
import type { CitationLookup, DocketLookup, RulingLookup } from "./lookup.js"
import type {
  AgreementMatrix,
  BenchStats,
  DocketPage,
  DocketStatus,
  Health,
  Metrics,
  SearchResult,
  VerdictKind,
} from "./types.js"

/**
 * The three fixed sentences. Shared verbatim with the CLI so the same empty
 * state reads the same way wherever it surfaces.
 */
const UNAVAILABLE_MESSAGE = "The archive is unavailable, so this cannot be confirmed absent."

function absentMessage(key: string): string {
  return `No docket matches ${key}`
}

function unsealedMessage(key: string): string {
  return `Docket ${key} is filed but not sealed. There is no ruling to read yet.`
}

/**
 * Sort orders `/ruling/search` accepts.
 *
 * The service rejects anything else with a 400 rather than falling back to a
 * default, so this list is the whole vocabulary. It is exported because a caller
 * that offers the choice -- a CLI flag, a select box -- should validate against
 * the same four values the service checks, not against a list written twice.
 */
export const SEARCH_SORTS = ["relevance", "sealed_desc", "sealed_asc", "docket_asc"] as const

export type SearchSort = (typeof SEARCH_SORTS)[number]

/**
 * Sides an address filter can look at.
 *
 * `any` is the default because a party searching for its own cases is claimant
 * in some of them and respondent in the rest.
 */
export const SEARCH_ADDRESS_ROLES = ["any", "claimant", "respondent"] as const

export type SearchAddressRole = (typeof SEARCH_ADDRESS_ROLES)[number]

export interface SearchQuery {
  /** Free text. Omitted entirely when empty -- a purely structural query is legal. */
  readonly q?: string
  readonly verdict?: readonly VerdictKind[]
  readonly disputeClass?: readonly string[]
  readonly sealedFrom?: string
  readonly sealedTo?: string
  readonly minPanelSize?: number
  readonly maxPanelSize?: number
  readonly minConsensusBps?: number
  readonly maxConsensusBps?: number
  readonly hasDissent?: boolean
  readonly appealed?: boolean
  /** A wider panel actually re-examined the ruling, as opposed to an appeal merely being filed. */
  readonly appealHeard?: boolean
  readonly reversedOnAppeal?: boolean
  readonly caseCodePrefix?: string
  readonly cites?: number | bigint
  readonly citedBy?: number | bigint
  /**
   * Base58 account address. Returns the sealed cases that address was a party to.
   *
   * An address is a search, not a lookup: one address is a party to many cases,
   * so there is no single ruling to resolve it to. A malformed address is a 400
   * from the service rather than zero hits -- "that is not an address" and "no
   * case involves it" are different answers.
   *
   * The archive does not label an address as a wallet or as a program. Base58
   * does not distinguish them, and the filter claims only which side of a case
   * the address was on.
   */
  readonly address?: string
  /** Side to match `address` on. Defaults to `any` at the service when omitted. */
  readonly addressRole?: SearchAddressRole | (string & {})
  readonly sort?: SearchSort | (string & {})
  readonly limit?: number
  readonly offset?: number
}

export interface DocketQuery {
  readonly status?: DocketStatus
  readonly disputeClass?: string
  readonly filedFrom?: string
  readonly filedTo?: string
  readonly hasDissent?: boolean
  readonly appealed?: boolean
  readonly limit?: number
  /** Opaque cursor from the previous page. The archive grows while you walk it. */
  readonly cursor?: string
}

export interface ArchiveClient {
  readonly baseUrl: string
  getDocket(key: string, options?: RequestOptions): Promise<DocketLookup>
  listDockets(query?: DocketQuery, options?: RequestOptions): Promise<DocketPage>
  getRuling(key: string, options?: RequestOptions): Promise<RulingLookup>
  searchPrecedent(query?: SearchQuery, options?: RequestOptions): Promise<SearchResult>
  getBenchStats(options?: RequestOptions): Promise<BenchStats>
  getAgreementMatrix(options?: RequestOptions & { refresh?: boolean }): Promise<AgreementMatrix>
  getMetrics(options?: RequestOptions & { refresh?: boolean }): Promise<Metrics>
  getCitations(key: string, options?: RequestOptions): Promise<CitationLookup>
  health(options?: RequestOptions): Promise<Health>
}

/** Omitted rather than sent empty, so a blank filter never narrows a query. */
function listOrUndefined(values: readonly string[] | undefined): readonly string[] | undefined {
  return values && values.length > 0 ? values : undefined
}

function searchParams(query: SearchQuery): QueryValues {
  const text = query.q?.trim()
  return {
    // Sent only when there is something to score. An empty `q` would make the
    // service report a lexical search that never ran.
    q: text !== undefined && text !== "" ? text : undefined,
    verdict: listOrUndefined(query.verdict),
    dispute_class: listOrUndefined(query.disputeClass),
    sealed_from: query.sealedFrom,
    sealed_to: query.sealedTo,
    min_panel_size: query.minPanelSize,
    max_panel_size: query.maxPanelSize,
    min_consensus_bps: query.minConsensusBps,
    max_consensus_bps: query.maxConsensusBps,
    has_dissent: query.hasDissent,
    appealed: query.appealed,
    appeal_heard: query.appealHeard,
    reversed_on_appeal: query.reversedOnAppeal,
    case_code_prefix: query.caseCodePrefix,
    cites: query.cites,
    cited_by: query.citedBy,
    address: query.address,
    // Sent only when the caller chose a side. An omitted role lets the service
    // apply its own default rather than having this SDK restate it.
    address_role: query.addressRole,
    sort: query.sort,
    limit: query.limit,
    offset: query.offset,
  }
}

function docketParams(query: DocketQuery): QueryValues {
  return {
    status: query.status,
    dispute_class: query.disputeClass,
    filed_from: query.filedFrom,
    filed_to: query.filedTo,
    has_dissent: query.hasDissent,
    appealed: query.appealed,
    limit: query.limit,
    cursor: query.cursor,
  }
}

export function createArchiveClient(options: HttpOptions = {}): ArchiveClient {
  const transport = new HttpTransport(options)

  async function getDocket(key: string, requestOptions?: RequestOptions): Promise<DocketLookup> {
    try {
      const raw = await transport.get(
        `/docket/${encodeURIComponent(key)}`,
        undefined,
        requestOptions,
      )
      return { state: "found", docket: decodeDocket(raw) }
    } catch (error) {
      if (error instanceof NotFoundError) {
        return { state: "absent", key, message: absentMessage(key) }
      }
      if (error instanceof ArchiveUnavailableError) {
        return { state: "unavailable", message: UNAVAILABLE_MESSAGE }
      }
      throw error
    }
  }

  async function getRuling(key: string, requestOptions?: RequestOptions): Promise<RulingLookup> {
    try {
      const raw = await transport.get(
        `/ruling/${encodeURIComponent(key)}`,
        undefined,
        requestOptions,
      )
      return { state: "found", ruling: decodeRuling(raw) }
    } catch (error) {
      if (error instanceof ArchiveUnavailableError) {
        return { state: "unavailable", message: UNAVAILABLE_MESSAGE }
      }
      if (!(error instanceof NotFoundError)) {
        throw error
      }
    }

    // A 404 on the ruling means one of two different things, and one extra
    // request separates them. Without it, a docket filed forty seconds ago and
    // a docket that never existed give the caller the same answer.
    const docketLookup = await getDocket(key, requestOptions)
    if (docketLookup.state === "found") {
      return {
        state: "unsealed",
        key,
        docket: docketLookup.docket,
        message: unsealedMessage(key),
      }
    }
    if (docketLookup.state === "unavailable") {
      return { state: "unavailable", message: UNAVAILABLE_MESSAGE }
    }
    return { state: "absent", key, message: absentMessage(key) }
  }

  async function getCitations(
    key: string,
    requestOptions?: RequestOptions,
  ): Promise<CitationLookup> {
    try {
      const raw = await transport.get(
        `/precedent/${encodeURIComponent(key)}/citations`,
        undefined,
        requestOptions,
      )
      return { state: "found", graph: decodeCitationGraph(raw) }
    } catch (error) {
      if (error instanceof NotFoundError) {
        return { state: "absent", key, message: absentMessage(key) }
      }
      if (error instanceof ArchiveUnavailableError) {
        return { state: "unavailable", message: UNAVAILABLE_MESSAGE }
      }
      throw error
    }
  }

  async function listDockets(
    query: DocketQuery = {},
    requestOptions?: RequestOptions,
  ): Promise<DocketPage> {
    const raw = await transport.get("/docket", docketParams(query), requestOptions)
    return decodeDocketPage(raw)
  }

  async function searchPrecedent(
    query: SearchQuery = {},
    requestOptions?: RequestOptions,
  ): Promise<SearchResult> {
    // No catch. An `ArchiveUnavailableError` here would otherwise become zero
    // hits, and zero hits over an unread archive is a measurement nobody took.
    const raw = await transport.get("/ruling/search", searchParams(query), requestOptions)
    return decodeSearchResult(raw)
  }

  async function getBenchStats(requestOptions?: RequestOptions): Promise<BenchStats> {
    const raw = await transport.get("/bench", undefined, requestOptions)
    return decodeBenchStats(raw)
  }

  async function getAgreementMatrix(
    requestOptions?: RequestOptions & { refresh?: boolean },
  ): Promise<AgreementMatrix> {
    const raw = await transport.get(
      "/bench/agreement",
      { refresh: requestOptions?.refresh === true ? true : undefined },
      requestOptions,
    )
    return decodeAgreementMatrix(raw)
  }

  async function getMetrics(
    requestOptions?: RequestOptions & { refresh?: boolean },
  ): Promise<Metrics> {
    const raw = await transport.get(
      "/metrics",
      { refresh: requestOptions?.refresh === true ? true : undefined },
      requestOptions,
    )
    return decodeMetrics(raw)
  }

  async function health(requestOptions?: RequestOptions): Promise<Health> {
    const raw = await transport.get("/health", undefined, requestOptions)
    return decodeHealth(raw)
  }

  return {
    baseUrl: transport.baseUrl,
    getDocket,
    listDockets,
    getRuling,
    searchPrecedent,
    getBenchStats,
    getAgreementMatrix,
    getMetrics,
    getCitations,
    health,
  }
}
