// Build @verdx/sdk. Two tsc passes -- ESM into dist/esm, CommonJS into dist/cjs -- then the
// per-directory "type" markers that let Node resolve the dual package correctly.
//
// Zero dependencies on purpose: node:child_process, node:fs and node:path only. A build that
// needs an install in order to describe itself cannot report honestly when the install is what
// is broken.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

const PACKAGE_NAME = "@verdx/sdk"

function fail(message) {
  console.error(`build FAIL: ${PACKAGE_NAME}: ${message}`)
  process.exit(1)
}

// import.meta.dirname landed in Node 20.11.0, which is exactly the floor package.json declares.
// Resolving the package root from the script location keeps the build correct no matter which
// directory it is invoked from.
const scriptDir = import.meta.dirname
if (!scriptDir) {
  fail(
    "import.meta.dirname is unavailable. Node >= 20.11.0 is required -- see package.json engines.",
  )
}

const packageRoot = resolve(scriptDir, "..")
const distDir = join(packageRoot, "dist")
const esmDir = join(distDir, "esm")
const cjsDir = join(distDir, "cjs")
const tscBin = join(packageRoot, "node_modules", ".bin", "tsc")

// 1. Clean. A stale dist is worse than no dist -- a removed source keeps shipping from it.
rmSync(distDir, { recursive: true, force: true })

// Stop the build and leave nothing behind. tsc emits its output even when it reports errors --
// noEmitOnError in tsconfig.json turns that off, but the guarantee should not rest on a flag
// somebody can flip. A half-written dist is worse than none: the CLI resolves @verdx/sdk against
// it and reports "no exported member" instead of "the SDK did not build".
function abortBuild(message, code) {
  rmSync(distDir, { recursive: true, force: true })
  console.error(`build FAIL: ${PACKAGE_NAME}: ${message}`)
  process.exit(code)
}

if (!existsSync(tscBin)) {
  abortBuild(
    `tsc was not found at ${tscBin}. Run "pnpm install" at the repo root so the package gets its ` +
      "own node_modules/.bin/tsc.",
    1,
  )
}

// 2 + 3. Compile. The compiler's exit code is the build's exit code -- a swallowed tsc failure
// turns a broken package into a green build and the breakage resurfaces at publish time.
function runTsc(label, project) {
  const result = spawnSync(tscBin, ["-p", project], { cwd: packageRoot, stdio: "inherit" })
  if (result.error) {
    abortBuild(`could not start tsc for ${label}: ${result.error.message}`, 1)
  }
  if (result.signal) {
    abortBuild(`tsc for ${label} was killed by signal ${result.signal}`, 1)
  }
  if (result.status !== 0) {
    abortBuild(
      `tsc for ${label} exited ${result.status}`,
      result.status === null ? 1 : result.status,
    )
  }
}

runTsc("esm", "tsconfig.json")
runTsc("cjs", "tsconfig.cjs.json")

// 4 + 5. Module-type markers. Node reads the nearest package.json above a file to decide how to
// parse it, so these two files are what make dist/cjs load under require() while the root
// package.json still says "type": "module".
const esmMarker = join(esmDir, "package.json")
const cjsMarker = join(cjsDir, "package.json")
mkdirSync(esmDir, { recursive: true })
mkdirSync(cjsDir, { recursive: true })
writeFileSync(esmMarker, `${JSON.stringify({ type: "module" }, null, 2)}\n`, "utf8")
writeFileSync(cjsMarker, `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`, "utf8")

// 6. Report what was actually produced. An empty tree scores full marks on every check that
// only looks for problems, so the file count is part of the verdict, not decoration.
function walk(dir, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(path, found)
    } else if (entry.isFile()) {
      found.push({ path, bytes: statSync(path).size })
    }
  }
  return found
}

// The two markers were written by this script, not emitted by the compiler. Counting them would
// let a compile that emitted nothing report scanned=2 and pass. One filtered list feeds every
// number below, so the set that is counted and the set that is reported cannot drift apart.
const markers = new Set([esmMarker, cjsMarker])
const emitted = walk(distDir, []).filter((file) => !markers.has(file.path))

function group(root) {
  const prefix = root + sep
  const files = emitted.filter((file) => file.path.startsWith(prefix))
  return { count: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) }
}

const esm = group(esmDir)
const cjs = group(cjsDir)
const scanned = emitted.length
const bytes = emitted.reduce((sum, file) => sum + file.bytes, 0)

const problems = []
if (scanned === 0) {
  problems.push("the compilers emitted no files at all")
}
if (esm.count === 0) {
  problems.push("dist/esm is empty")
}
if (cjs.count === 0) {
  problems.push("dist/cjs is empty")
}

// package.json "exports" names these paths. If one is missing the published package resolves to
// nothing, and npm will not tell you.
for (const entry of [
  join(esmDir, "index.js"),
  join(esmDir, "index.d.ts"),
  join(cjsDir, "index.js"),
]) {
  if (!existsSync(entry)) {
    problems.push(
      `missing entry point ${relative(packageRoot, entry)} named by package.json exports`,
    )
  }
}

// The ./chain subpath is a separate export. It is reported rather than enforced because
// src/chain may legitimately not exist yet while the package is being written.
const chainEntries = [join(esmDir, "chain", "index.js"), join(cjsDir, "chain", "index.js")]
const chainPresent = chainEntries.every((entry) => existsSync(entry))

const verdict = problems.length === 0 ? "PASS" : "FAIL"
const stream = verdict === "PASS" ? console.log : console.error
stream(`build ${PACKAGE_NAME}: verdict=${verdict} scanned=${scanned} bytes=${bytes}`)
stream(`  esm  files=${esm.count} bytes=${esm.bytes}  ${relative(packageRoot, esmDir)}`)
stream(`  cjs  files=${cjs.count} bytes=${cjs.bytes}  ${relative(packageRoot, cjsDir)}`)
stream(`  subpath ./chain  ${chainPresent ? "O" : "X (dist/**/chain/index.js not emitted)"}`)
for (const problem of problems) {
  console.error(`  X ${problem}`)
}

if (verdict !== "PASS") {
  process.exit(1)
}
