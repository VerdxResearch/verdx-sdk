/**
 * Program address seeds, at the byte level.
 *
 * Deriving an address needs curve arithmetic and therefore a Solana library.
 * Producing the seed bytes does not, so that half lives here and stays
 * dependency-free: a caller who already has `@solana/web3.js` passes these
 * straight to `PublicKey.findProgramAddressSync`, and a caller who does not can
 * still check that the bytes match what the program declares.
 *
 * Each builder below mirrors one `seeds = [...]` attribute in the program's
 * `#[derive(Accounts)]` structs, in the same order and at the same widths:
 *
 * ```text
 * bench     [b"bench"]
 * revision  [b"revision", revision.to_le_bytes()]                 u32
 * juror     [b"juror",    juror.key().as_ref()]                   32 bytes
 * docket    [b"docket",   docket_id.to_le_bytes()]                u64
 * panel     [b"panel",    docket_id.to_le_bytes(), &[round]]      u64 + u8
 * ruling    [b"ruling",   docket_id.to_le_bytes(), &[round]]      u64 + u8
 * appeal    [b"appeal",   docket_id.to_le_bytes(), &[round]]      u64 + u8
 * opinion   [b"opinion",  docket_id.to_le_bytes(), &[round], juror.key().as_ref()]
 * ```
 *
 * Only two of these are declared as PDAs in the IDL, so an Anchor client cannot
 * resolve the rest for itself; that is why the seed bytes are published here
 * rather than left implicit. The byte encoding is deterministic -- a property of
 * the encoding, not a claim about anything a panel produces.
 */

import { VerdxInputError } from "../errors.js"
import { utf8 } from "../hash.js"

/** `b"bench"` -- the single Bench account seed. */
export const BENCH_SEED: Uint8Array = utf8("bench")

/** `b"revision"` -- first seed of every BenchRevision account. */
export const REVISION_SEED: Uint8Array = utf8("revision")

/** `b"juror"` -- first seed of every Juror account. */
export const JUROR_SEED: Uint8Array = utf8("juror")

/** `b"docket"` -- first seed of every Docket account. */
export const DOCKET_SEED: Uint8Array = utf8("docket")

/** `b"panel"` -- first seed of every Panel account. */
export const PANEL_SEED: Uint8Array = utf8("panel")

/** `b"ruling"` -- first seed of every Ruling account. */
export const RULING_SEED: Uint8Array = utf8("ruling")

/** `b"appeal"` -- first seed of every Appeal account. */
export const APPEAL_SEED: Uint8Array = utf8("appeal")

/** `b"opinion"` -- first seed of every JurorOpinion account. */
export const OPINION_SEED: Uint8Array = utf8("opinion")

/** Length of an account address in bytes. */
export const PUBKEY_BYTES = 32

/** Highest value a `u64` docket id can take. */
const U64_MAX = 18_446_744_073_709_551_615n

/** Highest value a `u32` revision number can take. */
const U32_MAX = 4_294_967_295

/** Highest value a `u8` round number can take. */
const U8_MAX = 255

/**
 * Eight little-endian bytes, matching Rust's `u64::to_le_bytes`.
 *
 * Out of range throws rather than wrapping. A wrapped id would derive a
 * perfectly valid address for the wrong docket, and nothing downstream would
 * notice until the transaction failed against an account nobody meant to touch.
 */
export function u64le(value: bigint): Uint8Array {
  if (typeof value !== "bigint") {
    throw new VerdxInputError(`A docket id must be a bigint, received ${typeof value}.`)
  }
  if (value < 0n || value > U64_MAX) {
    throw new VerdxInputError(
      `Docket id ${value} is outside the u64 range 0..${U64_MAX}, so it has no seed encoding.`,
    )
  }
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, value, true)
  return bytes
}

/**
 * Narrows a seed component to an integer of the named width.
 *
 * Out of range throws for the same reason `u64le` throws: a wrapped value
 * derives a perfectly valid address for a different account.
 */
function narrow(value: number | bigint, max: number, width: string): number {
  const asNumber = typeof value === "bigint" ? Number(value) : value
  if (!Number.isInteger(asNumber)) {
    throw new VerdxInputError(
      `A ${width} seed component must be an integer, received ${String(value)}.`,
    )
  }
  if (asNumber < 0 || asNumber > max) {
    throw new VerdxInputError(
      `${String(value)} is outside the ${width} range 0..${max}, so it has no seed encoding.`,
    )
  }
  return asNumber
}

/** Four little-endian bytes, matching Rust's `u32::to_le_bytes`. */
export function u32le(value: number | bigint): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, narrow(value, U32_MAX, "u32"), true)
  return bytes
}

/** One byte, matching Rust's `&[round]` -- a `u8` written straight into the seed. */
export function u8(value: number | bigint): Uint8Array {
  return Uint8Array.of(narrow(value, U8_MAX, "u8"))
}

/** 32 raw address bytes, or anything that hands them over -- a `PublicKey` does. */
export type PubkeyLike = Uint8Array | { toBytes(): Uint8Array }

function readAddressBytes(key: { toBytes(): Uint8Array }): Uint8Array {
  const source = key as { toBytes?: () => unknown }
  const bytes = typeof source?.toBytes === "function" ? source.toBytes() : undefined
  if (!(bytes instanceof Uint8Array)) {
    throw new VerdxInputError(
      "An account address seed needs the raw bytes of the key. Pass a Uint8Array, or a " +
        "PublicKey -- anything with toBytes(). A base58 string is not accepted here because " +
        "decoding one needs a Solana library and this package has no dependencies.",
    )
  }
  return bytes
}

/**
 * The 32 address bytes a seed carries, checked for length.
 *
 * A short or long value would still hash to a valid program address, which is
 * exactly why the length is checked here instead of at the cluster.
 */
export function pubkeyBytes(key: PubkeyLike): Uint8Array {
  const bytes = key instanceof Uint8Array ? key : readAddressBytes(key)
  if (bytes.length !== PUBKEY_BYTES) {
    throw new VerdxInputError(
      `An account address seed is ${PUBKEY_BYTES} bytes; received ${bytes.length}.`,
    )
  }
  return bytes
}

/** Seeds of the Bench account: `[b"bench"]`. */
export function benchSeeds(): Uint8Array[] {
  return [BENCH_SEED]
}

/**
 * Seeds of one BenchRevision account: `[b"revision", revision_le]`.
 *
 * `revision` is the number the account itself carries. The program mints it as
 * `Bench.current_revision + 1`, so a caller deriving the revision in force
 * passes `Bench.current_revision`, and a caller deriving the one an update is
 * about to create passes that value plus one.
 */
export function revisionSeeds(revision: number | bigint): Uint8Array[] {
  return [REVISION_SEED, u32le(revision)]
}

/** Seeds of one Juror account: `[b"juror", juror_address]`. */
export function jurorSeeds(juror: PubkeyLike): Uint8Array[] {
  return [JUROR_SEED, pubkeyBytes(juror)]
}

/** Seeds of one Docket account: `[b"docket", docket_id_le]`. */
export function docketSeeds(docketId: bigint): Uint8Array[] {
  return [DOCKET_SEED, u64le(docketId)]
}

/** Seeds of one Panel account: `[b"panel", docket_id_le, round]`. */
export function panelSeeds(docketId: bigint, round: number | bigint): Uint8Array[] {
  return [PANEL_SEED, u64le(docketId), u8(round)]
}

/**
 * Seeds of one Ruling account: `[b"ruling", docket_id_le, round]`.
 *
 * Round 0 is the original hearing. An appeal seals its own ruling under its own
 * round, so the ruling in force is the one at `Docket.sealed_round` -- which is
 * not always the highest round the docket has reached.
 */
export function rulingSeeds(docketId: bigint, round: number | bigint): Uint8Array[] {
  return [RULING_SEED, u64le(docketId), u8(round)]
}

/**
 * Seeds of one Appeal account: `[b"appeal", docket_id_le, round]`.
 *
 * The round is the one the appeal opens, `Docket.round + 1`, not the round whose
 * ruling is being challenged.
 */
export function appealSeeds(docketId: bigint, round: number | bigint): Uint8Array[] {
  return [APPEAL_SEED, u64le(docketId), u8(round)]
}

/** Seeds of one JurorOpinion account: `[b"opinion", docket_id_le, round, juror_address]`. */
export function opinionSeeds(
  docketId: bigint,
  round: number | bigint,
  juror: PubkeyLike,
): Uint8Array[] {
  return [OPINION_SEED, u64le(docketId), u8(round), pubkeyBytes(juror)]
}
