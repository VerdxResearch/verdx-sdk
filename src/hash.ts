/**
 * Byte and digest helpers.
 *
 * Everything here is deterministic encoding: the same input always produces the
 * same bytes. That is what lets anyone holding the same evidence bundle recompute
 * the commitment a docket published before the panel ever ran, and get the same
 * 64 characters.
 *
 * There is no `node:crypto` import in this file and there must never be one. The
 * SDK is bundled for browsers as well as run in Node, and a `node:crypto` import
 * breaks a browser build at bundle time even for a caller who never hashes
 * anything. Web Crypto is present in Node 20.11 and in every current browser, so
 * it is the only digest source used.
 */

import { VerdxConfigError, VerdxInputError } from "./errors.js"

/** Shared encoder. UTF-8 is the only encoding this package commits over. */
const ENCODER = new TextEncoder()

/**
 * Minimal shape of the Web Crypto digest entry point.
 *
 * Declared structurally instead of leaning on the ambient `SubtleCrypto` type,
 * because that type arrives from the DOM lib in a browser build and from the
 * Node types in a Node build. Depending on either would make this package's
 * types depend on which lib a consumer happened to enable in their tsconfig.
 */
interface SubtleDigest {
  digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>
}

/** Largest byte length a 4-byte length prefix can describe. */
const MAX_PREFIXED_PART_BYTES = 0xffffffff

/** Resolves Web Crypto, or explains precisely what is missing. */
function subtleDigest(): SubtleDigest {
  const webCrypto = (globalThis as { crypto?: { subtle?: SubtleDigest } }).crypto
  const subtle = webCrypto === undefined ? undefined : webCrypto.subtle
  if (subtle === undefined) {
    throw new VerdxConfigError(
      "globalThis.crypto.subtle is unavailable, so no commitment can be computed. The VERDX " +
        "SDK needs Node 20.11 or newer, or a browser context served over https where Web " +
        "Crypto is exposed. There is no fallback: a digest that is cheap to forge would be " +
        "worse than no commitment at all, because it would still look like one.",
    )
  }
  return subtle
}

/** UTF-8 bytes of a string. */
export function utf8(text: string): Uint8Array {
  return ENCODER.encode(text)
}

/** Lowercase hex of a byte string, the form the archive and the chain both record. */
export function toHex(bytes: Uint8Array): string {
  let hex = ""
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0")
  }
  return hex
}

/**
 * Bytes of a hex string.
 *
 * Rejects an odd length and any character outside the alphabet rather than
 * skipping it. A value that quietly decoded to different bytes than the sender
 * wrote would compare unequal against a correct commitment for a reason nobody
 * reading either side could see.
 */
export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new VerdxInputError(
      `Hex string has an odd length (${hex.length}). Every byte is two hex characters.`,
    )
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new VerdxInputError("Hex string holds a character outside 0-9, a-f and A-F.")
  }
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/**
 * True when a value is exactly 64 hex characters, the shape of a SHA-256 digest.
 *
 * Case-insensitive, matching `fromHex`. The archive writes digests in lowercase,
 * but a value typed by hand or copied out of a block explorer often is not, and
 * calling that malformed would be wrong -- it is the same digest.
 */
export function isHex64(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value)
}

/** Joins byte strings end to end. Not injective on its own -- see `lenPrefixed`. */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * Injective, length-prefixed encoder for hash preimages.
 *
 * Each part is emitted as a 4-byte big-endian length followed by its raw bytes,
 * so no two distinct field lists can produce the same byte string. Plain
 * concatenation cannot promise that: `"a" + "bc"` and `"ab" + "c"` are the same
 * five bytes, so a party who controls two adjacent fields could move the boundary
 * between them, change what the preimage says, and still match the commitment.
 * Every preimage in this package that joins variable-length fields goes through
 * here for that reason.
 */
export function lenPrefixed(...parts: Array<Uint8Array | string>): Uint8Array {
  const encoded: Uint8Array[] = []
  let total = 0
  for (const part of parts) {
    const bytes = typeof part === "string" ? utf8(part) : part
    if (bytes.length > MAX_PREFIXED_PART_BYTES) {
      throw new VerdxInputError(
        `A preimage part is ${bytes.length} bytes, past the ${MAX_PREFIXED_PART_BYTES} bytes a ` +
          "4-byte length prefix can describe. A longer part would wrap the prefix and cost the " +
          "encoding the one property it exists for.",
      )
    }
    encoded.push(bytes)
    total += 4 + bytes.length
  }
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  let offset = 0
  for (const bytes of encoded) {
    // false selects big-endian, so the prefix reads the same on every host.
    view.setUint32(offset, bytes.length, false)
    offset += 4
    out.set(bytes, offset)
    offset += bytes.length
  }
  return out
}

/** SHA-256 of a byte string, or of the UTF-8 bytes of a string. */
export async function sha256(input: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof input === "string" ? utf8(input) : input
  const digest = await subtleDigest().digest("SHA-256", bytes)
  return new Uint8Array(digest)
}

/** SHA-256 as lowercase hex. */
export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  return toHex(await sha256(input))
}
