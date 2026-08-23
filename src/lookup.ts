/**
 * The three-way empty answer, typed.
 *
 * A read against the archive comes back three ways that a careless client
 * flattens into one: the record does not exist, the docket exists but no panel
 * has sealed it yet, and the archive could not be reached to answer at all. Only
 * the first is a confirmed absence. A caller who reads a 503 as "no such case"
 * has drawn a conclusion from a request that never received an answer, and a
 * caller who reads an unsealed docket as "no such ruling" has reported a case
 * that exists as one that does not.
 *
 * The states are values rather than exceptions because all three are ordinary
 * outcomes of a read, and a value cannot be swallowed by a `catch` that meant to
 * handle something else. `unwrapDocket` and `unwrapRuling` exist for the caller
 * who wants the exception form, and they keep the distinction in the error type.
 */

import { ArchiveUnavailableError, NotFoundError } from "./errors.js"
import type { CitationGraph, Docket, Ruling } from "./types.js"

/**
 * Fixed message for a confirmed absence.
 *
 * The three strings below are the wording the CLI prints, so the same situation
 * reads the same way through the library and through a terminal. They are used
 * here only as a fallback: the archive client fills the message in at the point
 * where it learns which case it is looking at.
 */
function absentMessage(key: string): string {
  return `No docket matches ${key}`
}

/** Fixed message for a docket that exists and has not been sealed. */
function unsealedMessage(key: string): string {
  return `Docket ${key} is filed but not sealed. There is no ruling to read yet.`
}

/** Fixed message for a read that never got an answer. Not a confirmed absence. */
const UNAVAILABLE_MESSAGE = "The archive is unavailable, so this cannot be confirmed absent."

/** Result of reading one docket. */
export type DocketLookup =
  | { readonly state: "found"; readonly docket: Docket }
  | { readonly state: "absent"; readonly key: string; readonly message: string }
  | { readonly state: "unavailable"; readonly message: string }

/**
 * Result of reading one ruling.
 *
 * `unsealed` is the arm that only exists here. The docket was found, the panel
 * has not finished, and the caller is holding a case with a future rather than a
 * case that never existed.
 */
export type RulingLookup =
  | { readonly state: "found"; readonly ruling: Ruling }
  | {
      readonly state: "unsealed"
      readonly key: string
      readonly docket: Docket | null
      readonly message: string
    }
  | { readonly state: "absent"; readonly key: string; readonly message: string }
  | { readonly state: "unavailable"; readonly message: string }

/** Result of reading the citations in and out of one ruling. */
export type CitationLookup =
  | { readonly state: "found"; readonly graph: CitationGraph }
  | { readonly state: "absent"; readonly key: string; readonly message: string }
  | { readonly state: "unavailable"; readonly message: string }

/**
 * Narrows any lookup union to its `found` arm.
 *
 * Written once over the shared `state` discriminator, so a lookup shape added
 * later gets the guard for free instead of gaining a fourth near-identical one
 * that can drift from the other three.
 */
export function isFound<T extends { state: string }>(
  lookup: T,
): lookup is Extract<T, { state: "found" }> {
  return lookup.state === "found"
}

/**
 * Returns the docket, or throws the failure the lookup describes.
 *
 * The two failures stay different types. `NotFoundError` means the archive
 * answered and said no such docket exists; `ArchiveUnavailableError` means it
 * never answered. Being able to catch one and not the other is the point.
 */
export function unwrapDocket(lookup: DocketLookup): Docket {
  switch (lookup.state) {
    case "found":
      return lookup.docket
    case "absent":
      throw new NotFoundError(lookup.key, lookup.message || absentMessage(lookup.key))
    case "unavailable":
      throw new ArchiveUnavailableError(lookup.message || UNAVAILABLE_MESSAGE)
  }
}

/**
 * Returns the ruling, or throws the failure the lookup describes.
 *
 * An unsealed docket throws `NotFoundError` too, because there is no ruling to
 * hand back, but it carries its own message: the docket is real and a panel is
 * still working, which is a different fact from the docket not existing. A caller
 * that needs to tell those apart should read the lookup rather than unwrap it.
 */
export function unwrapRuling(lookup: RulingLookup): Ruling {
  switch (lookup.state) {
    case "found":
      return lookup.ruling
    case "unsealed":
      throw new NotFoundError(lookup.key, lookup.message || unsealedMessage(lookup.key))
    case "absent":
      throw new NotFoundError(lookup.key, lookup.message || absentMessage(lookup.key))
    case "unavailable":
      throw new ArchiveUnavailableError(lookup.message || UNAVAILABLE_MESSAGE)
  }
}
