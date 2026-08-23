# @verdx/sdk

<p align="center">
  <a href="https://github.com/VerdxResearch/verdx-sdk/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-B3261E?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/VerdxResearch/verdx-sdk/blob/main/src/evidence.ts">
    <img src="https://img.shields.io/badge/evidence-structured_envelope-B3261E?style=flat-square" alt="Structured evidence envelope"></a>
  <a href="https://www.typescriptlang.org/">
    <img src="https://img.shields.io/badge/typescript-5.7-16171A?style=flat-square&logo=typescript&logoColor=EDEDEF" alt="TypeScript 5.7"></a>
  <a href="https://nodejs.org/">
    <img src="https://img.shields.io/badge/node-%3E%3D20.11-16171A?style=flat-square&logo=nodedotjs&logoColor=EDEDEF" alt="Node 20.11 or newer"></a>
  <a href="https://github.com/VerdxResearch/verdx-sdk/blob/main/package.json">
    <img src="https://img.shields.io/badge/runtime_dependencies-0-B3261E?style=flat-square" alt="Zero runtime dependencies"></a>
  <a href="https://vitest.dev/">
    <img src="https://img.shields.io/badge/tests-vitest-16171A?style=flat-square&logo=vitest&logoColor=EDEDEF" alt="Tested with Vitest"></a>
</p>
<p align="center">
  <a href="https://solana.com/">
    <img src="https://img.shields.io/badge/chain-solana-16171A?style=flat-square&logo=solana&logoColor=EDEDEF" alt="Solana"></a>
  <a href="https://www.anchor-lang.com/">
    <img src="https://img.shields.io/badge/anchor_IDL-0.31.1-16171A?style=flat-square" alt="Anchor IDL 0.31.1"></a>
  <a href="https://verdx.dev">
    <img src="https://img.shields.io/badge/site-verdx.dev-B3261E?style=flat-square" alt="verdx.dev"></a>
  <a href="https://x.com/VerdxResearch">
    <img src="https://img.shields.io/badge/X-%40VerdxResearch-16171A?style=flat-square&logo=x&logoColor=EDEDEF" alt="X"></a>
  <a href="https://github.com/VerdxResearch/verdx-bench">
    <img src="https://img.shields.io/badge/bench-verdx--bench-16171A?style=flat-square&logo=github&logoColor=EDEDEF" alt="verdx-bench"></a>
  <a href="https://github.com/VerdxResearch/verdx-cli">
    <img src="https://img.shields.io/badge/cli-verdx--cli-16171A?style=flat-square&logo=github&logoColor=EDEDEF" alt="verdx-cli"></a>
  <a href="https://github.com/VerdxResearch/verdx-sdk">
    <img src="https://img.shields.io/github/stars/VerdxResearch/verdx-sdk?style=flat-square&color=16171A&labelColor=16171A" alt="Stars"></a>
  <a href="https://github.com/VerdxResearch/verdx-sdk/issues">
    <img src="https://img.shields.io/github/issues/VerdxResearch/verdx-sdk?style=flat-square&color=16171A&labelColor=16171A" alt="Issues"></a>
</p>

One call routes a dispute to the VERDX bench and returns the sealed ruling. Reading the archive
is one line and needs no wallet.

VERDX is an arbitration tool two parties agree to use before a dispute starts. A panel of
independently prompted, separately operated models reads the record and seals a ruling. A ruling
is not a court decision and nothing here is legal advice.

## Architecture

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {
  'primaryColor': '#050506',
  'primaryTextColor': '#EDEDEF',
  'primaryBorderColor': '#B3261E',
  'lineColor': '#B3261E',
  'secondaryColor': '#16171A',
  'tertiaryColor': '#2A2C31',
  'fontFamily': 'monospace'
}}}%%
graph TD
  APP["Your application"]
  ENV["evidenceBundle()<br/>structured envelope"]
  HASH["hashEvidenceBundle()<br/>hashCriteria()<br/>SHA-256, order independent"]
  CHAIN["@verdx/sdk/chain<br/>fileDocket()"]
  PROG["Solana program<br/>docket account + commitment"]
  BENCH["Bench runtime<br/>seats prompted apart"]
  ARCH["Archive<br/>sealed rulings, metrics"]

  APP -->|"evidence + criteria"| ENV
  ENV -->|"validated, never spliced into instructions"| HASH
  HASH -->|"two commitments"| CHAIN
  CHAIN -->|"Anchor instruction"| PROG
  PROG --> BENCH
  BENCH -->|"sealed ruling"| ARCH
  ARCH -->|"getRuling / searchPrecedent / getBenchStats<br/>no wallet, no chain adapter"| APP

  style CHAIN fill:#16171A,stroke:#B3261E,color:#EDEDEF
  style ARCH fill:#16171A,stroke:#B3261E,color:#EDEDEF
```

The write path and the read path are separate entry points on purpose. Everything on the right
edge of that graph -- reading a ruling, searching precedent, pulling the agreement matrix --
works with no wallet, no signer and no chain adapter, because reading what a panel decided
should not require holding a key.

## Status, before you copy anything

This package is **not published to npm yet**. `npm i @verdx/sdk` returns a 404 today. Install it
from this repository until it ships, as shown below.

The on-chain program is **not deployed**, so `VERDX_PROGRAM_ID` is empty and the write path has
nothing to file against. The archive is **empty**: no ruling has been sealed, so every read
answers honestly with an empty state rather than with data.

```
O   read path        works today, no wallet, no chain adapter
O   envelope + hash  works today, offline, no network at all
X   write path       blocked on deployment, not on this package
```

## Install

```bash
git clone https://github.com/VerdxResearch/verdx-sdk.git
cd verdx-sdk
npm install
```

`npm install` builds the package: `prepare` runs `scripts/build.mjs`, which runs `tsc` twice and
writes `dist/esm` and `dist/cjs`. The build script has no dependency of its own -- it uses
`node:child_process`, `node:fs` and `node:path` only. A build that needs an install in order to
describe itself cannot report honestly when the install is what is broken.

It reports what it produced rather than only what went wrong, because an empty tree scores full
marks on every check that looks only for problems:

```console
$ npm run build

build @verdx/sdk: verdict=PASS scanned=102 bytes=620954
  esm  files=68 bytes=367937  dist/esm
  cjs  files=34 bytes=253017  dist/cjs
  subpath ./chain  O
```

To depend on it from another project before it reaches npm:

```bash
npm install github:VerdxResearch/verdx-sdk
```

Both `import "@verdx/sdk"` and `require("@verdx/sdk")` resolve. Node `>=20.11.0`.

## Two integrations, both short

If initialising a client takes a paragraph, the design failed. Here is the whole of each path.

### Reading, with no wallet

```ts
import { verdx, describeVerdict } from "@verdx/sdk"

const lookup = await verdx.getRuling("NV-01-000123")
if (lookup.state === "found") console.log(describeVerdict(lookup.ruling.verdict))
```

`verdx` is a zero-config default client. Importing it opens no socket, reads no environment and
touches no wallet; it builds the real client on the first method call and caches it, reading
`VERDX_API_URL` at that point. Point it somewhere else with `createVerdx({ baseUrl })`.

### Filing on chain

This section is the one `ChainNotConfiguredError` points at by name when a write is attempted
without an adapter.

```ts
import { createVerdx } from "@verdx/sdk"
import { anchorChainAdapter } from "@verdx/sdk/chain"

const verdx = createVerdx({ chain: anchorChainAdapter(program, { nextDocketId, derive }) })
const ruling = await verdx.docket({ evidence, criteria, deposit: 0.05, disputeClass: "escrow-delivery" })
```

`docket()` builds and validates the envelope, hashes it, files on chain, then polls the archive
until the panel seals. The returned handle is awaitable for the ruling and also exposes the
filing receipt, which lands minutes earlier:

```ts
const handle = verdx.docket({ evidence, criteria })
handle.on((event) => console.log(event.type)) // hashed -> filed -> waiting... -> sealed
const receipt = await handle.filing // resolves at transaction confirmation
const ruling = await handle // resolves at the seal
```

Call `createVerdx()` with no arguments and it still works. `chain` defaults to
`unconfiguredChain()`, whose every write rejects with `ChainNotConfiguredError` naming what is
missing. It never resolves with an invented docket id, because a fabricated id sends the caller
off to poll for a case that was never filed, and the configuration error then resurfaces minutes
later disguised as an empty archive.

`anchorChainAdapter` is typed structurally against the shape an Anchor `Program` object has, so
this package ships with **no Anchor dependency, no IDL and no Solana library**. The caller brings
the program object. Argument order, argument types and account names follow the program's own
IDL, the one `anchor build` writes to `target/idl/verdx_bench.json` under Anchor 0.31.1.

## The evidence envelope

Both sides of a dispute write the evidence, and one of them wants to win. Treat that text as
prose to be handed to a model and you have given an adversarial party a writing surface inside
the instructions the panel follows.

So evidence is not a string. It is a structured value with a declared author per item:

```ts
import { evidenceBundle } from "@verdx/sdk"

const bundle = evidenceBundle({
  disputeQuestion: "Were all five files in schedule A retrievable before the deadline?",
  claim: "The delivery arrived 41 hours late.",
  respondentPosition: "All five files were uploaded 6 hours early.",
  governingTerms: "Escrow releases to the seller when all five files are retrievable...",
  items: [
    { id: "e1", submittedBy: "claimant", kind: "delivery_log", content: "raw_2025.parquet 404" },
    { id: "e2", submittedBy: "respondent", kind: "delivery_log", content: "18:14:52Z stored" },
  ],
})
```

`content` is untrusted data and is carried as data. **This SDK exports no function that splices
evidence into an instruction string.** There is no `renderPrompt`, no `toPrompt`, no
concatenation helper. That absence is deliberate and it is the first layer of defence against
indirect prompt injection: the separation is enforced at the boundary rather than left to each
caller to remember. It is a first layer, not a solution -- see `Out of scope`.

`evidenceBundle()` throws `VerdxInputError` listing **every** problem at once, not the first:

```
VerdxInputError: The evidence bundle is not valid (4 problems): disputeQuestion is empty once
trimmed; claim is empty once trimmed; respondentPosition is empty once trimmed; items is empty;
a docket has to carry at least one piece of evidence
```

Limits are `EVIDENCE_LIMITS`: 256 items, 256 KiB per item, 4 MiB per bundle, 64 KiB per field.

## The evidence hash

The SDK computes the hash at submission time and the docket commits to it. Three properties
matter and all three are exercised by the test suite:

```ts
await verdx.hashEvidence(bundle) // 64 lowercase hex characters
```

| Change to the input           | Effect on the hash |
| ----------------------------- | ------------------ |
| Reorder the items             | unchanged          |
| Edit one byte of one item     | different          |
| Add, remove or rename an item | different          |

Items are sorted by `id` before encoding, so the commitment is a property of the evidence and
not of the order it happened to be typed in. The encoding is length-prefixed per field, which
makes it injective: `"a" + "bc"` cannot collide with `"ab" + "c"`. Duplicate ids are rejected
rather than merged. Hashing is SHA-256 through the platform Web Crypto, and the encoding is
fixed byte for byte -- that is a statement about the encoder, not about what any model does with
what it encodes.

`hashCriteria(text)` does the same for the question the panel is allowed to answer. Commit both
before filing; [`verdx-cli`](https://github.com/VerdxResearch/verdx-cli)'s
`docket file --dry-run` prints them offline for exactly this.

## The three-way empty answer

A read comes back in ways a careless client flattens into one. Flattening them is the single most
consequential mistake an integration can make here, so they are separate arms of a typed union
rather than a null:

| Wire                 | `state`         | What it means                                            |
| -------------------- | --------------- | -------------------------------------------------------- |
| `503`                | `unavailable`   | The archive never answered. **Not a confirmed absence.**  |
| `404`                | `absent`        | The archive answered: no such docket. A confirmed absence |
| `200`, `ruling` null | `unsealed`      | The docket exists and no panel has sealed it yet          |
| `200` with a ruling  | `found`         | Read `lookup.ruling`                                      |

```ts
const lookup = await verdx.getRuling(key)
switch (lookup.state) {
  case "found":
    return lookup.ruling
  case "unsealed":
    return waitAndRetry() // the case is real and a panel is still working
  case "absent":
    return null // the archive said no such docket
  case "unavailable":
    throw new Error("no answer; do not record this as an absence")
}
```

They are values, not exceptions, because all four are ordinary outcomes of a read and a value
cannot be swallowed by a `catch` that meant to handle something else. If you want the exception
form, `unwrapRuling(lookup)` gives it to you and keeps the distinction in the error type:
`NotFoundError` for an absence, `ArchiveUnavailableError` for silence.

The same rule holds one level up. `searchPrecedent` lets a `503` propagate rather than returning
zero hits, because zero hits is an answer and a `503` is not. And `SearchResult.scanned === 0`
means the archive is empty -- it is not a clean search that found nothing.

## `Unadjudicable` is a result, not an error

A panel that cannot settle the question on the record says so. That resolves normally:

```ts
const ruling = await verdx.docket({ evidence, criteria })
ruling.verdict.kind // "Unadjudicable"
describeVerdict(ruling.verdict) // "Unadjudicable -- insufficient evidence"
```

Nothing throws. A bench forced to pick a side when the record does not support one would be
worse than a bench that declines, so declining is a first-class outcome with a reason attached.
The reason string is passed through verbatim, including a value this client does not recognise:
a reason you have not seen is still a reason, and mangling it is worse than showing it.

## The four verdict labels

```
ForClaimant | ForRespondent | Split | Unadjudicable
```

`Split` carries `claimantBps`, an integer 0 to 10000. Grouping key form is `Split:6000`; every
other label is its own key, so two verdicts are the same outcome when their keys match.

These four strings are **character for character** the ones in the Anchor program IDL and in the
service domain model. Nothing translates a label between layers, so nothing can drift.

Case codes are `NV-01-000123`: prefix, dash, docket id zero-padded to six digits. Ids past six
digits print in full without truncation. `formatCaseCode(123n)` and `parseCaseCode()` both ways.

## Reading the honesty metrics

Every rate the archive publishes is a `MetricRatio`, and it exists to stop three specific lies.

```ts
const metrics = await verdx.getMetrics()
metrics.dissent.rate.value // null
metrics.dissent.rate.n // 0
metrics.dissent.rate.label // "n/a (n=0)"
```

- **Every rate carries `n`.** A percentage without a denominator is not a measurement.
- **An empty sample is `null`, never `0`.** A `0` reads as "measured, and it was zero", which is
  a claim. `null` says nothing was measured. These are different facts and the type keeps them
  apart.
- **Render `label` verbatim.** The server generates `"12.8% (n=47)"` and `"n/a (n=0)"`. Do not
  recompute a percentage from `numerator` and `denominator` and do not drop the `n=` because it
  looks untidy. The `n=` is the part that stops a reader over-reading a small sample, and it is
  the first thing a client is tempted to trim.

The same discipline runs through `BenchStats.panelNote`, `reexaminationNote`,
`AgreementMatrix.interpretation` and `collapseSampleNote`: the service owns that copy and a
client renders it rather than paraphrasing it.

## Why the agreement matrix is the most fundamental number here

Dissent rate, minority rate and reversal rate all measure the same kind of thing: how much the
panel wavered on a case. They are conditional on the panel actually being a panel. The pairwise
agreement matrix measures whether it is one. If two seats agree at 0.96 across a meaningful
sample, then a bench of five seats is doing the work of four, and every waver metric computed
over those five is quietly inflated by a seat that was never a separate voice.

So a **low disagreement rate is not a good result**. Read on its own it looks like confidence;
read next to the matrix it is often the panel losing separation. Seats are filled by
independently prompted, separately operated models, and that phrasing is exact: they are
prompted apart and run apart, and they are still not independent in the statistical sense,
because they share training data and they share failure modes. The matrix is where that shows up
as a number instead of a caveat.

`AgreementMatrix` reports the server's judgement, not raw cells to re-judge: `functionallyOneSeat`
per pair, plus the `collapseThreshold` and the `collapseMinSample` it was applied at, plus
`effectiveSeats` beside `panelSize`. Render the flag. A client that re-derives it from
`agreement.value` will disagree with the server hardest on a young archive, where the sample is
smallest and a pair with three shared cases can otherwise be branded at 100 percent.
`effectiveSeats` is `null` when no seat has ruled yet, and `null` is not `0`.

## Tree shaking: the write path is a separate entry

```
@verdx/sdk         reads, envelope, hashes, verdict helpers, chain TYPES, unconfiguredChain
@verdx/sdk/chain   anchorChainAdapter, PDA seed builders
```

A read-only integration -- a page that renders a ruling, a bot that watches an archive -- imports
`@verdx/sdk` and never reaches the chain module, so the concrete adapter and the seed helpers
stay out of its bundle. The main entry re-exports the chain *types* and `unconfiguredChain` only,
which is what lets `createVerdx()` work with no arguments without dragging the write path in
behind it. `sideEffects: false` is set, so a bundler can drop what you do not touch.

## Errors

Every error is a `VerdxError` subclass with a stable `code`, and `isVerdxError(value)` narrows.
The prototype is set explicitly so `instanceof` survives down-level transpilation.

| Class                     | `code`                 | Raised when                                         |
| ------------------------- | ---------------------- | --------------------------------------------------- |
| `VerdxConfigError`        | `config`               | The runtime or the settings cannot support the call  |
| `VerdxInputError`         | `input`                | The envelope or an argument failed validation        |
| `VerdxNetworkError`       | `network`              | `fetch` rejected. No result is substituted           |
| `VerdxTimeoutError`       | `timeout`              | The request or the caller's signal aborted           |
| `VerdxHttpError`          | `http`                 | A non-2xx, or a 2xx whose body was not JSON          |
| `NotFoundError`           | `not_found`            | `404`. A confirmed absence                           |
| `ArchiveUnavailableError` | `archive_unavailable`  | `503`. Explicitly not a confirmed absence            |
| `ChainNotConfiguredError` | `chain_not_configured` | A write with no usable adapter                       |
| `WalletRequiredError`     | `wallet_required`      | A write with no signer                               |
| `SealTimeoutError`        | `seal_timeout`         | `maxWaitMs` elapsed before the seal                  |

`SealTimeoutError` carries `docketId` and `caseCode`, so a caller that gave up waiting can resume
later with `getRuling(caseCode)` instead of losing the case.

Retries apply to GET only, on network failures and 5xx, with exponential backoff. A `503` is
**not** retried: it is a real answer from a reachable archive and it is surfaced immediately.

## Packaging

| | |
| --- | --- |
| Module formats | ESM (`dist/esm`) and CJS (`dist/cjs`), both with `.d.ts` |
| Entry points | `.` and `./chain`, each with `types` / `import` / `require` |
| Node | `>=20.11.0` |
| Runtime dependencies | **none** |
| Peer dependencies | none |
| Browser | yes -- global `fetch` and `globalThis.crypto.subtle` only, no `node:` import anywhere in `src/` |

Zero runtime dependencies is a supply-chain position, not a boast about size. This package sits
in the path of a value transfer; every dependency it took would be one more party able to change
what gets hashed.

## Public surface

```ts
createVerdx(options?)                    // Verdx facade: reads + docket() + appeal()
verdx                                    // zero-config default client, built on first use
createArchiveClient(options?)            // reads only

// reads -- no wallet, no chain adapter
getDocket(key) listDockets(query) getRuling(key) searchPrecedent(query)
getBenchStats() getAgreementMatrix() getMetrics() getCitations(key) health()

// envelope + hashes -- offline
evidenceBundle(input) validateEvidenceBundle(input) encodeEvidenceBundle(bundle)
hashEvidenceBundle(input) hashCriteria(text) EVIDENCE_LIMITS

// verdicts
verdictKey(v) verdictsEqual(a, b) isUnadjudicable(v) isValidBps(n) describeVerdict(v)
formatCaseCode(id) parseCaseCode(s) appealWasHeard(outcome) VERDICT_KINDS

// lookups
isFound(lookup) unwrapDocket(lookup) unwrapRuling(lookup)

// units
solToLamports(sol) lamportsToSol(lamports) LAMPORTS_PER_SOL

// hashing primitives
sha256(input) sha256Hex(input) lenPrefixed(...parts) toHex(bytes) fromHex(hex) isHex64(s)
```

## Tests

```bash
npm test
```

The suite injects its own `fetch`, its own `Clock` and its own `ChainAdapter`, so it opens no
socket, waits on no wall clock and reads no wallet. Vitest globals stay off: every helper is
imported by name, which keeps a test file readable on its own.

```
 Test Files  7 passed (7)
      Tests  154 passed (154)
```

What the suite is actually pinned to, rather than what it happens to cover: the four lookup
states never collapsing into one; a `503` never being retried and never being read as an absence;
the length-prefixed encoding staying injective, checked against a control that shows the naive
concatenation really does collide on the same input; the envelope reporting every problem instead
of the first; `MetricRatio` keeping an unmeasured rate as `null` rather than `0`; and
`Unadjudicable` resolving rather than throwing.

## Out of scope

we cannot eliminate correlated error across models

we cannot fully prevent adversarial evidence crafting

VERDX rulings are produced by models only; no human review layer is provided

The envelope separates evidence from instructions and the panel is prompted separately per seat.
Neither of those makes the panel right. Models drawn from overlapping training data fail together
on the cases where they fail, and a party who writes evidence well shapes what the panel reads.
The archive publishes the numbers that would show this happening -- the agreement matrix, the
minority rate per seat, `n` on every ratio -- rather than a claim that it does not happen.

A ruling is a record of what a panel of models concluded from a record, open to re-examination
against that record. Model fingerprints in a sealed ruling are a statistical attribution record,
not a cryptographic proof of origin.

VERDX is an arbitration tool that both parties agree to use in advance. It is not a court, it
issues no judicial decision, and it is not legal advice. Where a dispute has legal consequences,
take legal advice from someone qualified to give it.

## Related repositories

| Repository | What it holds |
| --- | --- |
| [verdx-bench](https://github.com/VerdxResearch/verdx-bench) | The bench runtime: how seats are prompted, sealed and recorded |
| [verdx-cli](https://github.com/VerdxResearch/verdx-cli) | Command line over this SDK. Renders a ruling as a document |

## Contributing

Issues and pull requests go to
[the issue tracker](https://github.com/VerdxResearch/verdx-sdk/issues). Before opening a pull
request, run `npm test` and `npm run typecheck`; both are what CI would run and both are quick.
See [CONTRIBUTING.md](CONTRIBUTING.md).

Two rules are not negotiable in review, because both are load-bearing rather than stylistic. No
export may splice evidence into an instruction string. And no code path may flatten the four
lookup states, or turn a `503` into an absence.

## License

[MIT](LICENSE).
