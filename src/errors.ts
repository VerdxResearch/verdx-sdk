/**
 * Failure taxonomy for the VERDX SDK.
 *
 * Every failure raised here is a `VerdxError` carrying a stable `code`, so a
 * caller branches on the kind of failure instead of matching message text that
 * is free to change.
 *
 * The distinction this file exists to protect is the one between three answers
 * that look alike and mean different things: the archive replied that no such
 * docket exists (`NotFoundError`), the archive could not be reached at all
 * (`ArchiveUnavailableError`), and the docket exists but no panel has sealed it
 * yet (not a failure at all, and modelled as a value in `lookup.ts`). Folding
 * those three into one empty result is the mistake this package works hardest
 * to prevent.
 */

/**
 * Cross-realm brand carried by every VERDX error.
 *
 * `instanceof` is the primary test, but it answers `false` when a dependency
 * tree ends up holding two copies of this package: each copy defines its own
 * `VerdxError` class and neither recognises the other's instances. `Symbol.for`
 * resolves through the global registry, so both copies brand with the identical
 * symbol and `isVerdxError` keeps answering correctly.
 */
const VERDX_ERROR_BRAND = Symbol.for("verdx.sdk.error")

/**
 * The sentence every `ArchiveUnavailableError` message carries.
 *
 * Kept character for character identical to the `unavailable` message in
 * `lookup.ts`. The two are the same statement reaching a caller by two routes,
 * a thrown error and a returned lookup state, and a reader who saw them worded
 * differently would reasonably assume they meant different things.
 */
const ARCHIVE_UNAVAILABLE_CAVEAT = "The archive is unavailable, so this cannot be confirmed absent."

/**
 * Composes the message for {@link ArchiveUnavailableError}.
 *
 * The caveat is added here rather than at each call site because it is the whole
 * reason the class exists: 503 and 404 are different answers, and a caller who
 * reads "unavailable" as "no such docket" has drawn a conclusion the archive
 * never supported. A caller-supplied detail is appended, never substituted, and
 * a detail that already carries the caveat is not doubled.
 */
function archiveUnavailableMessage(detail?: string): string {
  const extra = detail === undefined ? "" : detail.trim()
  if (extra === "") return ARCHIVE_UNAVAILABLE_CAVEAT
  if (extra.includes(ARCHIVE_UNAVAILABLE_CAVEAT)) return extra
  return `${ARCHIVE_UNAVAILABLE_CAVEAT} ${extra}`
}

/** Message for a poll that ran out of time before the panel sealed the docket. */
function sealTimeoutMessage(caseCode: string, waitedMs: number): string {
  return (
    `Docket ${caseCode} was still unsealed after ${waitedMs} ms. This is a wait that ran out, ` +
    `not a rejected filing -- the docket stands and the ruling can be read later with ` +
    `getRuling("${caseCode}").`
  )
}

/**
 * Base class for every failure the SDK raises.
 *
 * `code` is the field to branch on. The message is written for a person and is
 * allowed to improve between releases; the code is not.
 */
export class VerdxError extends Error {
  /** Stable machine-readable failure code. Branch on this, never on the message. */
  readonly code: string

  /** Marks this object as a VERDX error even across two copies of the package. */
  readonly [VERDX_ERROR_BRAND] = true

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message)
    // Restores the prototype chain that `extends Error` loses when a class is
    // emitted for an older target, so `instanceof` holds for every subclass.
    Object.setPrototypeOf(this, new.target.prototype)
    this.code = code
    // `new.target` is the class actually constructed, so each subclass reports
    // its own name without repeating it as a literal that could drift.
    this.name = new.target.name
    // `cause` is assigned rather than redeclared as a field: a field of the same
    // name would shadow the value a runtime with native `Error` cause support
    // has already set on `this`, and reset it to undefined.
    if (options !== undefined && options.cause !== undefined) {
      this.cause = options.cause
    }
  }
}

/** The host is missing a capability or a setting the SDK needs. */
export class VerdxConfigError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("config", message, options)
  }
}

/** The caller supplied something the SDK will not send or commit to. */
export class VerdxInputError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("input", message, options)
  }
}

/**
 * The request never produced a response.
 *
 * Distinct from every HTTP failure on purpose: nothing was answered, so nothing
 * about the archive's contents has been established.
 */
export class VerdxNetworkError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("network", message, options)
  }
}

/** A deadline elapsed before the response arrived. */
export class VerdxTimeoutError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("timeout", message, options)
  }
}

/**
 * The service answered, and the answer was not usable.
 *
 * `body` keeps whatever came back, parsed when it was JSON and raw text when it
 * was not, so a caller can log the service's own error shape instead of guessing
 * from the status alone. It is a positional argument because a failure worth
 * raising almost always has one, and burying it in an options bag is how it ends
 * up omitted at the call sites that needed it most.
 */
export class VerdxHttpError extends VerdxError {
  readonly status: number
  readonly body: unknown

  constructor(status: number, message: string, body?: unknown, options?: { cause?: unknown }) {
    super("http", message, options)
    this.status = status
    this.body = body
  }
}

/**
 * The archive could not answer, so nothing has been confirmed absent.
 *
 * Raised for HTTP 503. The first argument is an optional detail: the caveat
 * above is always part of the message, whatever the caller passes.
 */
export class ArchiveUnavailableError extends VerdxError {
  constructor(detail?: string, options?: { cause?: unknown }) {
    super("archive_unavailable", archiveUnavailableMessage(detail), options)
  }
}

/**
 * The archive answered and said no such record exists.
 *
 * Raised for HTTP 404. This is the confirmed absence, and it is the only one.
 * `key` is what was asked for, kept so a caller can report it without having to
 * parse it back out of the message.
 */
export class NotFoundError extends VerdxError {
  readonly key: string

  constructor(key: string, message?: string, options?: { cause?: unknown }) {
    // The default is the same sentence `lookup.ts` puts on an `absent` result,
    // so the error form and the value form of a confirmed absence read alike.
    super("not_found", message === undefined ? `No docket matches ${key}` : message, options)
    this.key = key
  }
}

/** The operation needs a signer and none was supplied. */
export class WalletRequiredError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("wallet_required", message, options)
  }
}

/**
 * A write was attempted with no chain adapter behind it.
 *
 * Always a rejection, never a fabricated receipt. A caller who receives this has
 * learned that nothing was filed, which is the only honest answer available.
 */
export class ChainNotConfiguredError extends VerdxError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("chain_not_configured", message, options)
  }
}

/**
 * The poll gave up before the panel sealed the docket.
 *
 * Carries the docket id and case code because the filing is still on chain: the
 * caller has not lost the case, only the wait, and can read the ruling later.
 */
export class SealTimeoutError extends VerdxError {
  readonly docketId: bigint
  readonly caseCode: string
  readonly waitedMs: number

  constructor(
    docketId: bigint,
    caseCode: string,
    waitedMs: number,
    message?: string,
    options?: { cause?: unknown },
  ) {
    super(
      "seal_timeout",
      message === undefined ? sealTimeoutMessage(caseCode, waitedMs) : message,
      options,
    )
    this.docketId = docketId
    this.caseCode = caseCode
    this.waitedMs = waitedMs
  }
}

/**
 * True when a value is a VERDX error.
 *
 * Checks the brand as well as `instanceof`, so the answer survives a dependency
 * tree that ended up with two copies of this package.
 */
export function isVerdxError(value: unknown): value is VerdxError {
  if (value instanceof VerdxError) return true
  return typeof value === "object" && value !== null && VERDX_ERROR_BRAND in value
}
