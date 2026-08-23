/**
 * The adapter you get when you have not supplied one.
 *
 * It exists so that `createVerdx()` works with no arguments and no wallet.
 * Every write rejects and says what is missing; nothing here ever resolves.
 * A placeholder that returned a plausible docket id would send the caller off
 * to poll the archive for a case that was never filed, and the failure would
 * surface minutes later as an empty archive rather than as the configuration
 * error it actually is.
 *
 * The refusal names settings, never missing instructions. The bench program
 * carries the whole filing and appeal path on chain; what is absent here is the
 * connection to it -- a program id, a cluster to reach it on, a signer, and the
 * IDL to build the client from.
 */

import { ChainNotConfiguredError } from "../errors.js"
import { READS_NEED_NO_CHAIN } from "./adapter.js"
import type {
  AppealRequest,
  ChainAdapter,
  FileDocketRequest,
  FiledAppeal,
  FiledDocket,
} from "./adapter.js"

const HOW_TO_SUPPLY =
  'Pass `chain` to createVerdx({ chain }) -- see the "Filing on chain" section of the README. ' +
  "Building one takes four settings: the program id, an RPC url for the cluster that program " +
  "is deployed to, a keypair that can sign, and the IDL `anchor build` writes to " +
  "target/idl/verdx_bench.json. verdx-cli reads them from VERDX_PROGRAM_ID, VERDX_RPC_URL, " +
  "VERDX_KEYPAIR and VERDX_IDL."

function refuse(consequence: string, reason: string | undefined): ChainNotConfiguredError {
  const parts = [
    `No chain adapter is configured, so ${consequence} and nothing was sent to any cluster.`,
    HOW_TO_SUPPLY,
    READS_NEED_NO_CHAIN,
  ]
  const trimmed = reason?.trim()
  if (trimmed) {
    parts.push(trimmed)
  }
  return new ChainNotConfiguredError(parts.join(" "))
}

/**
 * A chain adapter that refuses every write, with an actionable message.
 *
 * @param reason Appended to the message. Use it to say which setting was
 *   missing, so the caller does not have to guess which of several possible
 *   causes applied.
 */
export function unconfiguredChain(reason?: string): ChainAdapter {
  return {
    kind: "unconfigured",
    programId: null,
    cluster: "unconfigured",
    payer: null,
    fileDocket(_request: FileDocketRequest): Promise<FiledDocket> {
      return Promise.reject(refuse("this docket was not filed", reason))
    },
    fileAppeal(_request: AppealRequest): Promise<FiledAppeal> {
      return Promise.reject(refuse("this appeal was not filed", reason))
    },
    // `fetchDocketState` is deliberately absent rather than present and
    // returning null. Null would read as "the program has no such docket",
    // which is a statement about the chain; there is no chain here to make it
    // about. Callers feature-detect the method instead.
  }
}
