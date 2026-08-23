/**
 * `@verdx/sdk` -- the public entry point.
 *
 * Reading the archive is one line and needs no wallet:
 *
 * ```ts
 * import { verdx } from "@verdx/sdk"
 * const lookup = await verdx.getRuling("NV-01-000123")
 * ```
 *
 * Filing needs a chain adapter, which lives behind `@verdx/sdk/chain` so a
 * read-only integration never pulls the write path into its bundle. Only the
 * chain TYPES and `unconfiguredChain` are re-exported here.
 *
 * VERDX is an agreed arbitration tool. Its rulings come from models with no
 * human review layer; they are not court decisions and not legal advice.
 */

export * from "./errors.js"
export * from "./hash.js"
export * from "./types.js"
export * from "./verdict.js"
export * from "./lookup.js"
export * from "./evidence.js"
export * from "./http.js"
export * from "./archive.js"
export * from "./events.js"
export * from "./verdx.js"

// Types plus the one adapter that needs no configuration. `anchorChainAdapter`
// and the PDA seed helpers stay behind `@verdx/sdk/chain`.
export type {
  AppealRequest,
  ChainAdapter,
  FileDocketRequest,
  FiledAppeal,
  FiledDocket,
  OnChainDocketState,
} from "./chain/adapter.js"
export { unconfiguredChain } from "./chain/unconfigured.js"

import type { Verdx } from "./verdx.js"
import { createVerdx } from "./verdx.js"
import type { ArchiveClient, DocketQuery, SearchQuery } from "./archive.js"
import type { ChainAdapter, FiledAppeal } from "./chain/adapter.js"
import type { EvidenceBundle, EvidenceBundleInput } from "./evidence.js"
import type { RequestOptions } from "./http.js"
import type { CitationLookup, DocketLookup, RulingLookup } from "./lookup.js"
import type {
  AgreementMatrix,
  BenchStats,
  DocketPage,
  Health,
  Metrics,
  SearchResult,
} from "./types.js"
import type { AppealInput, DocketHandle, DocketInput } from "./verdx.js"

/**
 * The default client, built on first use.
 *
 * Importing this module must not read the environment, open a socket or touch
 * a wallet -- a page that only renders a ruling should not pay for a client it
 * may never call. So every member below builds the real client on its first
 * invocation and caches it, and `VERDX_API_URL` is read at that point rather
 * than at module load.
 */
let cached: Verdx | null = null

function client(): Verdx {
  if (cached === null) {
    cached = createVerdx()
  }
  return cached
}

export const verdx: Verdx = {
  get baseUrl(): string {
    return client().baseUrl
  },
  get archive(): ArchiveClient {
    return client().archive
  },
  get chain(): ChainAdapter {
    return client().chain
  },

  getDocket: (key: string, options?: RequestOptions): Promise<DocketLookup> =>
    client().getDocket(key, options),
  listDockets: (query?: DocketQuery, options?: RequestOptions): Promise<DocketPage> =>
    client().listDockets(query, options),
  getRuling: (key: string, options?: RequestOptions): Promise<RulingLookup> =>
    client().getRuling(key, options),
  searchPrecedent: (query?: SearchQuery, options?: RequestOptions): Promise<SearchResult> =>
    client().searchPrecedent(query, options),
  getBenchStats: (options?: RequestOptions): Promise<BenchStats> => client().getBenchStats(options),
  getAgreementMatrix: (
    options?: RequestOptions & { refresh?: boolean },
  ): Promise<AgreementMatrix> => client().getAgreementMatrix(options),
  getMetrics: (options?: RequestOptions & { refresh?: boolean }): Promise<Metrics> =>
    client().getMetrics(options),
  getCitations: (key: string, options?: RequestOptions): Promise<CitationLookup> =>
    client().getCitations(key, options),
  health: (options?: RequestOptions): Promise<Health> => client().health(options),

  docket: (input: DocketInput): DocketHandle => client().docket(input),
  appeal: (input: AppealInput): Promise<FiledAppeal> => client().appeal(input),
  hashEvidence: (input: EvidenceBundleInput | EvidenceBundle): Promise<string> =>
    client().hashEvidence(input),
  hashCriteria: (criteria: string): Promise<string> => client().hashCriteria(criteria),
}
