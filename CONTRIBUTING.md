# Contributing to @verdx/sdk

Thanks for looking. This package sits in the path of a value transfer, so the bar for a change
is a little different from a typical utility library.

## Getting set up

```bash
git clone https://github.com/VerdxResearch/verdx-sdk.git
cd verdx-sdk
npm install        # also builds, via the prepare script
npm test
npm run typecheck
```

Node `>=20.11.0`. There are no runtime dependencies and there is no dependency needed to build --
`scripts/build.mjs` uses `node:child_process`, `node:fs` and `node:path` only.

## What a pull request needs

- **A test that fails without the change.** A test added alongside a fix should be shown to fail
  on the unfixed code. A test that passes both ways measures nothing.
- **`npm test` and `npm run typecheck` both green.** Both are quick.
- **No new runtime dependency.** Every dependency this package took would be one more party able
  to change what gets hashed. Open an issue first if you believe one is unavoidable.
- **No `node:` import in `src/`.** The package runs in browsers as well as in Node. Hashing goes
  through the platform Web Crypto for this reason.

## Two rules that are not stylistic

These two are refused in review regardless of how the change is written, because both are the
reason a design decision exists rather than a preference about how to express it.

1. **No export may splice evidence into an instruction string.** Evidence is authored by parties
   to a dispute and is carried as data. There is deliberately no `renderPrompt`, no `toPrompt`
   and no concatenation helper, and adding one would move the defence against indirect prompt
   injection from the boundary back into every caller's memory.
2. **No code path may flatten the four lookup states, and a `503` may never become an absence.**
   `found`, `unsealed`, `absent` and `unavailable` are four different facts. A client that reads
   an unreachable archive as "no such docket" reports a real case as non-existent, and does so
   most confidently at exactly the moment it is least entitled to the conclusion.

## Style

Prettier settings are in `.prettierrc`: no semicolons, double quotes, 100 columns. Comments
explain why a thing is the way it is; a comment that restates the line below it is noise.

Everything in this repository is written in English, including comments and commit messages.
Commit messages are plain sentences -- no `feat:` / `fix:` prefixes.

## Reporting a problem

Open an issue at <https://github.com/VerdxResearch/verdx-sdk/issues>. If the problem is a wrong
result rather than a crash, include the input that produced it: for the envelope and the hashes
that is enough to reproduce offline, with no network and no chain.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
