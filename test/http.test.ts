/**
 * The transport's one job: a decoded body or a typed error, never anything in
 * between.
 *
 * The retry policy is the part with teeth. A network failure and a 5xx are
 * worth another attempt; a 503 is not, because it is a real answer from a
 * reachable archive saying its own dependency is down, and grinding through
 * retries only delays the caller learning that. Timers are faked wherever a
 * retry gap exists, so no test here waits on the wall clock.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ArchiveUnavailableError,
  NotFoundError,
  VerdxConfigError,
  VerdxHttpError,
  VerdxNetworkError,
  VerdxTimeoutError,
} from "../src/errors.js"
import { DEFAULT_API_URL, HttpTransport } from "../src/http.js"
import { abortError, json, networkError, recordingFetch, text } from "./support/fixtures.js"

const BASE = "https://archive.test"

/**
 * Runs a request with the timers faked and drains the retry gaps.
 *
 * The backoff is 300 ms then 600 ms of real time otherwise. Faking it is what
 * lets the retry policy be asserted rather than assumed.
 */
async function drainRetries<T>(start: () => Promise<T>): Promise<T> {
  vi.useFakeTimers()
  try {
    const pending = start()
    // Attached before any awaiting, so a rejection during the drain below is
    // never an unhandled rejection.
    const settled = pending.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    for (let round = 0; round < 8; round += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
    }
    const outcome = await settled
    if (!outcome.ok) throw outcome.error
    return outcome.value
  } finally {
    vi.useRealTimers()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("construction", () => {
  it("defaults to the published API url", () => {
    const transport = new HttpTransport({ fetch: recordingFetch(() => json({})).impl })
    expect(transport.baseUrl).toBe(DEFAULT_API_URL)
  })

  it("strips trailing slashes so a path is never joined onto a double slash", () => {
    const transport = new HttpTransport({
      baseUrl: `${BASE}///`,
      fetch: recordingFetch(() => json({})).impl,
    })
    expect(transport.baseUrl).toBe(BASE)
  })

  it("rejects a relative base url at construction, not later inside fetch", () => {
    expect(
      () => new HttpTransport({ baseUrl: "/api", fetch: recordingFetch(() => json({})).impl }),
    ).toThrow(VerdxConfigError)
  })

  it("rejects a fetch that is not a function", () => {
    expect(
      () => new HttpTransport({ baseUrl: BASE, fetch: "nope" as unknown as typeof fetch }),
    ).toThrow(VerdxConfigError)
  })
})

describe("query encoding", () => {
  it("skips null and undefined, repeats array keys and stringifies bigints", async () => {
    const fetchDouble = recordingFetch(() => json({ ok: true }))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    await transport.get("/ruling/search", {
      q: "escrow",
      verdict: ["Split", "Unadjudicable"],
      limit: 10,
      has_dissent: false,
      cites: 9007199254740993n,
      empty: undefined,
      cleared: null,
    })
    const url = new URL(fetchDouble.calls[0]!.url)
    expect(url.searchParams.get("q")).toBe("escrow")
    expect(url.searchParams.getAll("verdict")).toEqual(["Split", "Unadjudicable"])
    expect(url.searchParams.get("limit")).toBe("10")
    expect(url.searchParams.get("has_dissent")).toBe("false")
    expect(url.searchParams.get("cites")).toBe("9007199254740993")
    expect(url.searchParams.has("empty")).toBe(false)
    expect(url.searchParams.has("cleared")).toBe(false)
  })

  it("sends a bare url when there is nothing to query", async () => {
    const fetchDouble = recordingFetch(() => json({}))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    await transport.get("/health")
    expect(fetchDouble.calls[0]!.url).toBe(`${BASE}/health`)
  })
})

describe("status mapping", () => {
  it("returns the parsed body on 200", async () => {
    const fetchDouble = recordingFetch(() => json({ status: "ok" }))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    expect(await transport.get("/health")).toEqual({ status: "ok" })
  })

  it("turns 404 into NotFoundError carrying the last path segment as the key", async () => {
    const fetchDouble = recordingFetch(() => json({ message: "no such docket" }, 404))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    let caught: unknown
    try {
      await transport.get("/docket/NV-01-000999")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(NotFoundError)
    expect((caught as NotFoundError).key).toBe("NV-01-000999")
    expect((caught as NotFoundError).message).toBe("no such docket")
  })

  it("turns 503 into ArchiveUnavailableError, which is not an HTTP error", async () => {
    const fetchDouble = recordingFetch(() => json({ detail: "index rebuilding" }, 503))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    let caught: unknown
    try {
      await transport.get("/docket/NV-01-000123")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ArchiveUnavailableError)
    // Deliberately not a VerdxHttpError: that is what keeps 503 off the retry path.
    expect(caught).not.toBeInstanceOf(VerdxHttpError)
    expect((caught as ArchiveUnavailableError).message).toContain(
      "cannot be confirmed absent",
    )
    expect((caught as ArchiveUnavailableError).message).toContain("index rebuilding")
  })

  it("keeps the service's own error body on any other failing status", async () => {
    const fetchDouble = recordingFetch(() => json({ error: "bad sort" }, 400))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    let caught: unknown
    try {
      await transport.get("/ruling/search")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxHttpError)
    expect((caught as VerdxHttpError).status).toBe(400)
    expect((caught as VerdxHttpError).body).toEqual({ error: "bad sort" })
    expect((caught as VerdxHttpError).message).toBe("bad sort")
  })

  it("treats a 2xx that is not JSON as an error, never as an empty object", async () => {
    const fetchDouble = recordingFetch(() => text("<html>proxy splash page</html>"))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 2 })
    let caught: unknown
    try {
      await transport.get("/health")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxHttpError)
    expect((caught as VerdxHttpError).status).toBe(502)
    // A malformed payload is not a server-side failure a second attempt clears.
    expect(fetchDouble.calls).toHaveLength(1)
  })

  it("turns an unreachable host into VerdxNetworkError, never into an empty result", async () => {
    const fetchDouble = recordingFetch(() => {
      throw networkError()
    })
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    let caught: unknown
    try {
      await transport.get("/health")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxNetworkError)
    expect((caught as VerdxNetworkError).message).toContain("not a confirmed absence")
  })
})

describe("retry policy", () => {
  it("retries a network failure and returns the answer the retry got", async () => {
    const fetchDouble = recordingFetch((_url, attempt) => {
      if (attempt < 2) throw networkError()
      return json({ status: "ok" })
    })
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 2 })
    const body = await drainRetries(() => transport.get("/health"))
    expect(body).toEqual({ status: "ok" })
    expect(fetchDouble.calls).toHaveLength(3)
  })

  it("retries a 500 and gives up after the configured number of attempts", async () => {
    const fetchDouble = recordingFetch(() => json({ message: "boom" }, 500))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 2 })
    await expect(drainRetries(() => transport.get("/health"))).rejects.toBeInstanceOf(
      VerdxHttpError,
    )
    expect(fetchDouble.calls).toHaveLength(3)
  })

  it("does NOT retry a 503", async () => {
    // The archive answered. Retrying only delays the caller learning that its
    // dependency is down, and the answer will not change inside the window.
    const fetchDouble = recordingFetch(() => json({ message: "db down" }, 503))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 3 })
    await expect(transport.get("/health")).rejects.toBeInstanceOf(ArchiveUnavailableError)
    expect(fetchDouble.calls).toHaveLength(1)
  })

  it("does not retry a 404 or a 400", async () => {
    const missing = recordingFetch(() => json({}, 404))
    await expect(
      new HttpTransport({ baseUrl: BASE, fetch: missing.impl, retries: 3 }).get("/docket/x"),
    ).rejects.toBeInstanceOf(NotFoundError)
    expect(missing.calls).toHaveLength(1)

    const bad = recordingFetch(() => json({}, 400))
    await expect(
      new HttpTransport({ baseUrl: BASE, fetch: bad.impl, retries: 3 }).get("/ruling/search"),
    ).rejects.toBeInstanceOf(VerdxHttpError)
    expect(bad.calls).toHaveLength(1)
  })

  it("makes exactly one attempt when retries is 0", async () => {
    const fetchDouble = recordingFetch(() => {
      throw networkError()
    })
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 0 })
    await expect(transport.get("/health")).rejects.toBeInstanceOf(VerdxNetworkError)
    expect(fetchDouble.calls).toHaveLength(1)
  })

  it("clamps a negative retry count to zero rather than looping", async () => {
    const fetchDouble = recordingFetch(() => {
      throw networkError()
    })
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: -5 })
    await expect(transport.get("/health")).rejects.toBeInstanceOf(VerdxNetworkError)
    expect(fetchDouble.calls).toHaveLength(1)
  })
})

describe("deadlines", () => {
  it("reports a timeout as VerdxTimeoutError and says nothing was read", async () => {
    const fetchDouble = recordingFetch(() => {
      throw abortError()
    })
    const transport = new HttpTransport({
      baseUrl: BASE,
      fetch: fetchDouble.impl,
      timeoutMs: 1234,
      retries: 2,
    })
    let caught: unknown
    try {
      await transport.get("/health")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxTimeoutError)
    expect((caught as VerdxTimeoutError).code).toBe("timeout")
    expect((caught as VerdxTimeoutError).message).toContain("1234 ms")
    expect((caught as VerdxTimeoutError).message).toContain(
      "not a statement about what the archive holds",
    )
    // A deadline is not retryable: the caller asked for a bound and got one.
    expect(fetchDouble.calls).toHaveLength(1)
  })

  it("reports a caller abort as the caller's, not as a deadline the SDK set", async () => {
    const controller = new AbortController()
    controller.abort(new Error("the user navigated away"))
    const fetchDouble = recordingFetch(() => json({}))
    const transport = new HttpTransport({ baseUrl: BASE, fetch: fetchDouble.impl, retries: 2 })
    let caught: unknown
    try {
      await transport.get("/health", undefined, { signal: controller.signal })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(VerdxTimeoutError)
    expect((caught as VerdxTimeoutError).message).toContain("aborted by the caller")
    expect((caught as VerdxTimeoutError).cause).toBe(controller.signal.reason)
  })

  it("honours a per-request timeout over the client default", async () => {
    const fetchDouble = recordingFetch(() => {
      throw abortError()
    })
    const transport = new HttpTransport({
      baseUrl: BASE,
      fetch: fetchDouble.impl,
      timeoutMs: 30_000,
      retries: 0,
    })
    await expect(transport.get("/health", undefined, { timeoutMs: 77 })).rejects.toThrow(/77 ms/)
  })
})
