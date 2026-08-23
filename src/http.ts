/**
 * The HTTP transport. One job: turn a request into a decoded body or into a
 * typed error, and never into anything in between.
 *
 * The rules that carry weight here are all about not inventing an answer:
 *
 * - A `fetch` that rejects becomes `VerdxNetworkError`. It never becomes an
 *   empty page, a zero count or a null ruling. "The archive says there is
 *   nothing" and "I could not reach the archive" are different sentences and
 *   the caller has to be able to tell them apart.
 * - `503` is surfaced immediately and is never retried. It is a real answer
 *   from a reachable archive saying its own dependency is down, and grinding
 *   through retries only delays the caller learning that.
 * - A `2xx` whose body is not JSON is an error, not an empty object.
 *
 * Zero runtime dependencies: the global `fetch` and nothing else.
 */

import {
  ArchiveUnavailableError,
  NotFoundError,
  VerdxConfigError,
  VerdxHttpError,
  VerdxNetworkError,
  VerdxTimeoutError,
} from "./errors.js"

/** Published API. Overridable per client and by `VERDX_API_URL`. */
export const DEFAULT_API_URL = "https://api.verdx.dev"

const SDK_VERSION = "0.1.0"
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_RETRIES = 2
const RETRY_BASE_MS = 300
const RETRY_CEILING_MS = 4_000
/** Longest slice of an unparseable body quoted back in an error message. */
const BODY_EXCERPT = 300

export interface HttpOptions {
  /** Defaults to `VERDX_API_URL`, then to {@link DEFAULT_API_URL}. */
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
  readonly headers?: Readonly<Record<string, string>>
  /** GET only, network and 5xx only, never 503. Default 2. */
  readonly retries?: number
  readonly userAgent?: string
}

export interface RequestOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export type QueryValues = Record<
  string,
  string | number | boolean | bigint | null | undefined | readonly (string | number)[]
>

/**
 * Errors that must not be retried even though their shape says they could be.
 *
 * Held outside the error objects so nothing leaks into the public type. The
 * one member so far is the synthesised 502 for a `2xx` that was not JSON --
 * that is a malformed payload, not a server-side failure that a second attempt
 * could clear.
 */
const NO_RETRY = new WeakSet<object>()

function markNoRetry<E extends object>(error: E): E {
  NO_RETRY.add(error)
  return error
}

function isRetryable(error: unknown): boolean {
  if (typeof error === "object" && error !== null && NO_RETRY.has(error)) {
    return false
  }
  if (error instanceof VerdxNetworkError) {
    return true
  }
  // `ArchiveUnavailableError` is deliberately not a `VerdxHttpError`, so 503
  // cannot reach this branch and cannot be retried.
  if (error instanceof VerdxHttpError) {
    return error.status >= 500
  }
  return false
}

function envValue(name: string): string | undefined {
  const host = globalThis as { process?: { env?: Record<string, string | undefined> } }
  const value = host.process?.env?.[name]
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function normaliseBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "")
  try {
    // Parsed for the side effect of rejecting a value that is not a URL. A
    // relative base would only fail later, inside `fetch`, as a confusing
    // network error.
    void new URL(trimmed)
  } catch (cause) {
    throw new VerdxConfigError(
      `baseUrl must be an absolute URL, received ${JSON.stringify(value)}.`,
      { cause },
    )
  }
  return trimmed
}

function joinUrl(baseUrl: string, path: string): string {
  const suffix = path.startsWith("/") ? path : `/${path}`
  return `${baseUrl}${suffix}`
}

/** Array values repeat the key, which is what the service reads for `verdict` and `dispute_class`. */
function buildQuery(query: QueryValues | undefined): string {
  if (!query) {
    return ""
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined) {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value as readonly (string | number)[]) {
        if (item === null || item === undefined) {
          continue
        }
        params.append(key, String(item))
      }
      continue
    }
    params.append(key, String(value))
  }
  const text = params.toString()
  return text === "" ? "" : `?${text}`
}

function unrefTimer(timer: unknown): void {
  const handle = timer as { unref?: () => void }
  if (typeof handle?.unref === "function") {
    // A pending retry timer must not hold a Node process open on its own.
    handle.unref()
  }
}

/**
 * Sleep between retry attempts, cancellable by the caller's signal.
 *
 * Deliberately not unref'd. During this gap the request is the only thing the
 * caller is waiting on, so an unref'd timer would let a Node process exit
 * between two attempts and the awaited promise would never settle -- a request
 * that vanishes rather than fails.
 */
function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(
        new VerdxTimeoutError("The request was aborted before the retry.", {
          cause: signal.reason,
        }),
      )
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(
        new VerdxTimeoutError("The request was aborted while waiting to retry.", {
          cause: signal?.reason,
        }),
      )
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

interface ComposedSignal {
  readonly signal: AbortSignal | undefined
  release(): void
}

/**
 * A timeout signal composed with the caller's own.
 *
 * `AbortSignal.timeout` plus `AbortSignal.any` when the runtime has them; a
 * hand-rolled controller otherwise, so an older runtime still gets a timeout
 * rather than a request that hangs forever.
 */
function composeSignal(timeoutMs: number, caller: AbortSignal | undefined): ComposedSignal {
  const wantsTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
  if (!wantsTimeout) {
    return { signal: caller, release: () => {} }
  }

  const factory = AbortSignal as unknown as {
    timeout?: (ms: number) => AbortSignal
    any?: (signals: readonly AbortSignal[]) => AbortSignal
  }

  if (typeof factory.timeout === "function") {
    const timeoutSignal = factory.timeout(timeoutMs)
    if (!caller) {
      return { signal: timeoutSignal, release: () => {} }
    }
    if (typeof factory.any === "function") {
      return { signal: factory.any([timeoutSignal, caller]), release: () => {} }
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)
  unrefTimer(timer)
  const onAbort = (): void => {
    controller.abort(caller?.reason)
  }
  if (caller) {
    if (caller.aborted) {
      controller.abort(caller.reason)
    } else {
      caller.addEventListener("abort", onAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    release: () => {
      clearTimeout(timer)
      caller?.removeEventListener("abort", onAbort)
    },
  }
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted === true) {
    return true
  }
  const name = (error as { name?: unknown } | null | undefined)?.name
  return name === "AbortError" || name === "TimeoutError"
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > BODY_EXCERPT ? `${flat.slice(0, BODY_EXCERPT)}...` : flat
}

/**
 * Pull the human sentence out of the service's `{ error, message, detail }`
 * body, falling back to whatever the response actually contained.
 */
function messageFrom(body: unknown, text: string, status: number, statusText: string): string {
  if (typeof body === "object" && body !== null) {
    const shape = body as { message?: unknown; detail?: unknown; error?: unknown }
    if (typeof shape.message === "string" && shape.message.trim() !== "") {
      return shape.message.trim()
    }
    if (typeof shape.detail === "string" && shape.detail.trim() !== "") {
      return shape.detail.trim()
    }
    if (typeof shape.error === "string" && shape.error.trim() !== "") {
      return shape.error.trim()
    }
  }
  const raw = excerpt(text)
  if (raw !== "") {
    return raw
  }
  return statusText.trim() !== "" ? statusText : `HTTP ${status}`
}

/** The last path segment, used as the key a 404 is reported against. */
function keyFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const segments = parsed.pathname.split("/").filter((part) => part !== "")
    return segments.length > 0 ? decodeURIComponent(segments[segments.length - 1] as string) : url
  } catch {
    return url
  }
}

export class HttpTransport {
  readonly baseUrl: string

  private readonly fetchImpl: typeof globalThis.fetch
  private readonly timeoutMs: number
  private readonly headers: Readonly<Record<string, string>>
  private readonly retries: number
  private readonly userAgent: string

  constructor(options: HttpOptions = {}) {
    this.baseUrl = normaliseBaseUrl(options.baseUrl ?? envValue("VERDX_API_URL") ?? DEFAULT_API_URL)

    const supplied = options.fetch ?? globalThis.fetch
    if (typeof supplied !== "function") {
      throw new VerdxConfigError(
        "This runtime has no global fetch. VERDX needs Node 20.11 or newer, or a browser, " +
          "or an explicit `fetch` in the client options.",
      )
    }
    // Bound so a detached global still has its own receiver in a browser.
    this.fetchImpl = options.fetch ?? supplied.bind(globalThis)

    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.headers = options.headers ?? {}
    this.retries = Math.max(0, options.retries ?? DEFAULT_RETRIES)
    this.userAgent = options.userAgent ?? `verdx-sdk/${SDK_VERSION}`
  }

  async get<T = unknown>(path: string, query?: QueryValues, options?: RequestOptions): Promise<T> {
    const url = `${joinUrl(this.baseUrl, path)}${buildQuery(query)}`
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs
    const callerSignal = options?.signal

    let attempt = 0
    for (;;) {
      try {
        return await this.send<T>(url, timeoutMs, callerSignal)
      } catch (error) {
        if (attempt >= this.retries || !isRetryable(error)) {
          throw error
        }
        attempt += 1
        const wait = Math.min(RETRY_CEILING_MS, RETRY_BASE_MS * 2 ** (attempt - 1))
        await delay(wait, callerSignal)
      }
    }
  }

  private async send<T>(
    url: string,
    timeoutMs: number,
    callerSignal: AbortSignal | undefined,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", ...this.headers }
    // Browsers strip this one from the request guard. That is fine; it is a
    // courtesy to the server log, never something correctness rests on.
    headers["user-agent"] = this.userAgent

    const composed = composeSignal(timeoutMs, callerSignal)
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers,
        signal: composed.signal,
      })
    } catch (error) {
      if (isAbort(error, composed.signal)) {
        if (callerSignal?.aborted === true) {
          throw new VerdxTimeoutError(
            `The request to ${url} was aborted by the caller.`,
            // The caller's own reason is kept. Replacing it with a generic
            // timeout would hide why they cancelled.
            { cause: callerSignal.reason },
          )
        }
        throw new VerdxTimeoutError(
          `${url} did not answer within ${timeoutMs} ms. Nothing was read, so this is not ` +
            "a statement about what the archive holds.",
          { cause: error },
        )
      }
      throw new VerdxNetworkError(
        `Could not reach ${url}. No response was received, so this is not a confirmed absence ` +
          "and no result has been substituted for it.",
        { cause: error },
      )
    } finally {
      composed.release()
    }

    const text = await this.readBody(response, url)

    if (response.ok) {
      try {
        return JSON.parse(text) as T
      } catch (cause) {
        throw markNoRetry(
          new VerdxHttpError(
            502,
            `${url} answered ${response.status} but the body was not JSON: ${excerpt(text)}`,
            text,
            { cause },
          ),
        )
      }
    }

    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      // Left as text. A non-JSON error body is still worth handing back.
    }
    const message = messageFrom(body, text, response.status, response.statusText)

    if (response.status === 404) {
      throw new NotFoundError(keyFromUrl(url), message)
    }
    if (response.status === 503) {
      // Not retried. A reachable archive said its own dependency is down, and
      // that answer will not change inside a retry window. The class puts its
      // own "this is not a confirmed absence" caveat in front of this detail.
      throw new ArchiveUnavailableError(message)
    }
    throw new VerdxHttpError(response.status, message, body)
  }

  private async readBody(response: Response, url: string): Promise<string> {
    try {
      return await response.text()
    } catch (cause) {
      throw new VerdxNetworkError(
        `The connection to ${url} closed before the body finished arriving. Nothing was read.`,
        { cause },
      )
    }
  }
}
