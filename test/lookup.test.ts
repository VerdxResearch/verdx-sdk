/**
 * The empty answers, and the line between them.
 *
 * `found`, `unsealed`, `absent` and `unavailable` are four different facts that
 * a careless client renders as one blank row. Only `absent` is a confirmed
 * absence: a 503 is a request that was never answered, and an unsealed docket
 * is a real case with a future. This file exists to make sure the archive
 * client never lets two of the four meet.
 */

import { describe, expect, it } from "vitest"
import { createArchiveClient } from "../src/archive.js"
import { ArchiveUnavailableError, NotFoundError, VerdxHttpError } from "../src/errors.js"
import type { CitationLookup, DocketLookup, RulingLookup } from "../src/lookup.js"
import { isFound, unwrapDocket, unwrapRuling } from "../src/lookup.js"
import type { Docket, Ruling } from "../src/types.js"
import { docketWire, json, recordingFetch, rulingWire } from "./support/fixtures.js"

const BASE = "https://archive.test"

function clientFor(handler: (url: string, attempt: number) => Response) {
  const fetchDouble = recordingFetch(handler)
  const archive = createArchiveClient({
    baseUrl: BASE,
    fetch: fetchDouble.impl,
    // Retries would only add wall-clock delay here; none of these statuses is
    // retryable, and the ones that are get their own file.
    retries: 0,
  })
  return { archive, calls: fetchDouble.calls }
}

/** Which endpoint a recorded url belongs to, without leaning on query strings. */
function pathOf(url: string): string {
  return new URL(url).pathname
}

describe("unwrapDocket and unwrapRuling", () => {
  const docket = { caseCode: "NV-01-000123" } as Docket
  const ruling = { caseCode: "NV-01-000123" } as Ruling

  it("hands back the value on found", () => {
    expect(unwrapDocket({ state: "found", docket })).toBe(docket)
    expect(unwrapRuling({ state: "found", ruling })).toBe(ruling)
  })

  it("throws NotFoundError for a confirmed absence, carrying the key", () => {
    const lookup: DocketLookup = {
      state: "absent",
      key: "NV-01-000999",
      message: "No docket matches NV-01-000999",
    }
    try {
      unwrapDocket(lookup)
      throw new Error("unwrapDocket should have thrown")
    } catch (error) {
      expect(error).toBeInstanceOf(NotFoundError)
      expect((error as NotFoundError).key).toBe("NV-01-000999")
      expect((error as NotFoundError).code).toBe("not_found")
    }
  })

  it("throws ArchiveUnavailableError for a read that never got an answer", () => {
    const lookup: DocketLookup = { state: "unavailable", message: "" }
    let caught: unknown
    try {
      unwrapDocket(lookup)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ArchiveUnavailableError)
    // The two failures are separate types so a caller can catch one alone.
    expect(caught).not.toBeInstanceOf(NotFoundError)
    expect((caught as ArchiveUnavailableError).message).toContain("cannot be confirmed absent")
  })

  it("keeps unsealed and absent apart in the message even though both throw NotFoundError", () => {
    const unsealed: RulingLookup = {
      state: "unsealed",
      key: "NV-01-000123",
      docket: null,
      message: "Docket NV-01-000123 is filed but not sealed. There is no ruling to read yet.",
    }
    const absent: RulingLookup = {
      state: "absent",
      key: "NV-01-000123",
      message: "No docket matches NV-01-000123",
    }
    expect(() => unwrapRuling(unsealed)).toThrow(/filed but not sealed/)
    expect(() => unwrapRuling(absent)).toThrow(/No docket matches/)
    expect(() => unwrapRuling(unsealed)).toThrow(NotFoundError)
    expect(() => unwrapRuling(absent)).toThrow(NotFoundError)
  })

  it("throws ArchiveUnavailableError, not NotFoundError, on an unreadable archive", () => {
    const lookup: RulingLookup = { state: "unavailable", message: "" }
    expect(() => unwrapRuling(lookup)).toThrow(ArchiveUnavailableError)
    expect(() => unwrapRuling(lookup)).not.toThrow(NotFoundError)
  })

  it("narrows any lookup union with one guard", () => {
    const found: CitationLookup = { state: "found", graph: {} as never }
    const gone: CitationLookup = { state: "absent", key: "k", message: "m" }
    expect(isFound(found)).toBe(true)
    expect(isFound(gone)).toBe(false)
  })
})

describe("getRuling", () => {
  it("returns found when the archive has a sealed ruling", async () => {
    const { archive, calls } = clientFor(() => json(rulingWire()))
    const lookup = await archive.getRuling("NV-01-000123")
    expect(lookup.state).toBe("found")
    expect(isFound(lookup) && lookup.ruling.caseCode).toBe("NV-01-000123")
    expect(calls).toHaveLength(1)
    expect(pathOf(calls[0]!.url)).toBe("/ruling/NV-01-000123")
  })

  it("returns unsealed, with the docket, when the case exists but has no ruling", async () => {
    // The second request is the whole point: without it a docket filed forty
    // seconds ago and one that never existed give the caller the same answer.
    const { archive, calls } = clientFor((url) =>
      pathOf(url).startsWith("/ruling/")
        ? json({ message: "no ruling" }, 404)
        : json(docketWire({ status: "UnderReview" })),
    )
    const lookup = await archive.getRuling("NV-01-000123")
    expect(lookup.state).toBe("unsealed")
    if (lookup.state !== "unsealed") throw new Error("expected unsealed")
    expect(lookup.docket?.status).toBe("UnderReview")
    expect(lookup.message).toContain("filed but not sealed")
    expect(calls.map((call) => pathOf(call.url))).toEqual([
      "/ruling/NV-01-000123",
      "/docket/NV-01-000123",
    ])
  })

  it("returns absent only when both the ruling and the docket are confirmed missing", async () => {
    const { archive } = clientFor(() => json({ message: "gone" }, 404))
    const lookup = await archive.getRuling("NV-01-000999")
    expect(lookup.state).toBe("absent")
    if (lookup.state !== "absent") throw new Error("expected absent")
    expect(lookup.key).toBe("NV-01-000999")
    expect(lookup.message).toBe("No docket matches NV-01-000999")
  })

  it("returns unavailable when the ruling read itself was refused with 503", async () => {
    const { archive, calls } = clientFor(() => json({ message: "db down" }, 503))
    const lookup = await archive.getRuling("NV-01-000123")
    expect(lookup.state).toBe("unavailable")
    // No follow-up: nothing was learned about the docket either.
    expect(calls).toHaveLength(1)
  })

  it("does NOT report absent when the ruling is 404 and the docket read is 503", async () => {
    // The failure this whole module exists to prevent. A confirmed 404 on the
    // ruling plus an unread docket is not evidence that the case never existed.
    const { archive, calls } = clientFor((url) =>
      pathOf(url).startsWith("/ruling/")
        ? json({ message: "no ruling" }, 404)
        : json({ message: "db down" }, 503),
    )
    const lookup = await archive.getRuling("NV-01-000123")
    expect(lookup.state).toBe("unavailable")
    expect(lookup.state).not.toBe("absent")
    expect(calls).toHaveLength(2)
  })

  it("lets a 500 propagate instead of turning it into an empty answer", async () => {
    const { archive } = clientFor(() => json({ message: "boom" }, 500))
    await expect(archive.getRuling("NV-01-000123")).rejects.toBeInstanceOf(VerdxHttpError)
  })

  it("gives the four states four different discriminators", async () => {
    const states = new Set<string>()
    for (const handler of [
      () => json(rulingWire()),
      (url: string) =>
        pathOf(url).startsWith("/ruling/") ? json({}, 404) : json(docketWire()),
      () => json({}, 404),
      () => json({}, 503),
    ]) {
      const { archive } = clientFor(handler as (url: string) => Response)
      states.add((await archive.getRuling("NV-01-000123")).state)
    }
    expect([...states].sort()).toEqual(["absent", "found", "unavailable", "unsealed"])
  })
})

describe("getDocket", () => {
  it("returns found, absent and unavailable and never confuses the last two", async () => {
    const found = await clientFor(() => json(docketWire())).archive.getDocket("NV-01-000123")
    expect(found.state).toBe("found")

    const absent = await clientFor(() => json({}, 404)).archive.getDocket("NV-01-000999")
    expect(absent.state).toBe("absent")

    const unavailable = await clientFor(() => json({}, 503)).archive.getDocket("NV-01-000123")
    expect(unavailable.state).toBe("unavailable")
    if (unavailable.state !== "unavailable") throw new Error("expected unavailable")
    expect(unavailable.message).toContain("cannot be confirmed absent")
  })

  it("percent-encodes the key rather than splicing it into the path", async () => {
    const { archive, calls } = clientFor(() => json(docketWire()))
    await archive.getDocket("NV-01/000123")
    expect(calls[0]!.url).toBe(`${BASE}/docket/NV-01%2F000123`)
  })
})

describe("getCitations", () => {
  it("keeps absent and unavailable apart", async () => {
    const absent = await clientFor(() => json({}, 404)).archive.getCitations("NV-01-000999")
    expect(absent.state).toBe("absent")

    const unavailable = await clientFor(() => json({}, 503)).archive.getCitations("NV-01-000123")
    expect(unavailable.state).toBe("unavailable")
  })
})

describe("searchPrecedent", () => {
  it("throws on 503 rather than reporting zero hits", async () => {
    // Zero hits is a measurement. An outage is not, and returning an empty
    // result set here would publish one as the other.
    const { archive } = clientFor(() => json({ message: "db down" }, 503))
    await expect(archive.searchPrecedent({ q: "escrow" })).rejects.toBeInstanceOf(
      ArchiveUnavailableError,
    )
  })

  it("omits an empty free-text query instead of reporting a search that never ran", async () => {
    const { archive, calls } = clientFor(() =>
      json({
        hits: [],
        scanned: 0,
        matched: 0,
        returned: 0,
        query_terms: [],
        lexical: false,
        sort: "relevance",
        backend: "sql",
        address: null,
        address_role: null,
        unsealed_dockets_for_address: null,
        archive_available: true,
      }),
    )
    await archive.searchPrecedent({ q: "   ", verdict: ["Split", "Unadjudicable"] })
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.has("q")).toBe(false)
    // An array repeats the key, which is what the service reads.
    expect(url.searchParams.getAll("verdict")).toEqual(["Split", "Unadjudicable"])
  })

  it("drops an empty filter list so a blank selection never narrows the query", async () => {
    const { archive, calls } = clientFor(() =>
      json({
        hits: [],
        scanned: 0,
        matched: 0,
        returned: 0,
        query_terms: [],
        lexical: false,
        sort: "relevance",
        backend: "sql",
        address: null,
        address_role: null,
        unsealed_dockets_for_address: null,
        archive_available: true,
      }),
    )
    await archive.searchPrecedent({ verdict: [], disputeClass: [] })
    const url = new URL(calls[0]!.url)
    expect(url.searchParams.has("verdict")).toBe(false)
    expect(url.searchParams.has("dispute_class")).toBe(false)
  })
})
