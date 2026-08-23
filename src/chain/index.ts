/**
 * `@verdx/sdk/chain` -- everything the write path needs.
 *
 * This entry point is separate on purpose. A read-only integration imports
 * `@verdx/sdk` and never reaches this module, so the concrete adapter and the
 * seed helpers stay out of its bundle. The main entry re-exports the chain
 * types and `unconfiguredChain` only.
 */

export type {
  AppealRequest,
  ChainAdapter,
  FileDocketRequest,
  FiledAppeal,
  FiledDocket,
  OnChainDocketState,
} from "./adapter.js"
export { READS_NEED_NO_CHAIN } from "./adapter.js"

export {
  APPEAL_SEED,
  BENCH_SEED,
  DOCKET_SEED,
  JUROR_SEED,
  OPINION_SEED,
  PANEL_SEED,
  PUBKEY_BYTES,
  REVISION_SEED,
  RULING_SEED,
  appealSeeds,
  benchSeeds,
  docketSeeds,
  jurorSeeds,
  opinionSeeds,
  panelSeeds,
  pubkeyBytes,
  revisionSeeds,
  rulingSeeds,
  u32le,
  u64le,
  u8,
} from "./pda.js"
export type { PubkeyLike } from "./pda.js"

export { unconfiguredChain } from "./unconfigured.js"

export { anchorChainAdapter } from "./anchor.js"
export type {
  AnchorChainOptions,
  AnchorEncoders,
  AnchorMethodBuilderLike,
  AnchorPdaDerivations,
  AnchorProgramLike,
} from "./anchor.js"
