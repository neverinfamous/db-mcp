import { spawnSync } from 'node:child_process'
import { type Dirent, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type CheckTarget = 'lint' | 'typecheck' | undefined

export type ParsedCliArgs =
  | { ok: true; target: CheckTarget; noCache: boolean }
  | { ok: false; error: string }

export interface HealthStatus {
  lintOk: boolean
  typecheckOk: boolean
  codeMapOk: boolean
}

export interface FileLengthResult {
  ok: boolean
  scanned: number
  warnings: Array<{ path: string; lines: number }>
  violations: Array<{ path: string; lines: number }>
}

const SKIP_DIRS = new Set([
  '.git',
  'vendor',
  'third_party',
  'node_modules',
  'dist',
  'coverage',
  'build',
  '.next',
  'out',
  '.wrangler',
  '.turbo',
  '.output',
  '.svelte-kit',
  '.test-output',
])

// skills/datadog contains synced upstream MIT-licensed Datadog sub-skills (see skills/README.md)
// and is intentionally excluded from the repo's 500-line ceiling enforcement.
const WALK_TARGETS: ReadonlyArray<{ dir: string; includeMarkdown: boolean; isSrc: boolean }> = [
  { dir: 'src', includeMarkdown: false, isSrc: true },
  { dir: 'scripts', includeMarkdown: false, isSrc: false },
  { dir: 'tests', includeMarkdown: false, isSrc: false },
  { dir: join('skills', 'sqlite'), includeMarkdown: true, isSrc: false },
  { dir: join('skills', 'opentelemetry'), includeMarkdown: true, isSrc: false },
  { dir: join('test-server', 'scripts'), includeMarkdown: false, isSrc: false },
]

const CODE_EXT_RE = /\.(ts|tsx|js|mjs|cjs)$/
const MD_EXT_RE = /\.md$/
const EXCLUDED_TEST_RE = /\.(test|spec|bench)\./
const DTS_EXT_RE = /\.d\.ts$/
const PATH_STARTS_WITH_RE =
  /(?:realpathSync|path\.resolve)\([^)]*\)(?:(?!path\.relative)[\s\S]){0,120}\.startsWith\((?!['"]\.\.['"])/
const BUF_STARTS_WITH = Buffer.from('.startsWith(')
const BUF_REALPATH = Buffer.from('realpathSync')
const BUF_PATH_RESOLVE = Buffer.from('path.resolve')

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let target: CheckTarget
  let noCache = false
  let endOfOptions = false

  for (const arg of argv) {
    if (arg.trim() === '') {
      return { ok: false, error: 'Blank argument is not allowed. Expected "lint", "typecheck", or "--no-cache".' }
    }
    if (!endOfOptions && arg === '--') {
      endOfOptions = true
      continue
    }
    if (!endOfOptions && arg === '--no-cache') {
      noCache = true
      continue
    }
    if (!endOfOptions && arg.startsWith('-')) {
      return { ok: false, error: `Unknown flag: ${arg}` }
    }
    if (arg !== 'lint' && arg !== 'typecheck') {
      return { ok: false, error: `Unknown check target "${arg}". Expected "lint" or "typecheck".` }
    }
    if (target !== undefined) {
      return { ok: false, error: `Duplicate check target "${arg}".` }
    }
    target = arg
  }

  if (noCache && target === 'typecheck') {
    return { ok: false, error: '--no-cache is only supported for "lint" or full runs.' }
  }

  return { ok: true, target, noCache }
}

function runCommand(command: string, args: readonly string[]): boolean {
  const [exe, finalArgs] =
    process.platform === 'win32'
      ? [process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/c', command, ...args]]
      : [command, [...args]]
  const result = spawnSync(exe, finalArgs, {
    stdio: 'inherit',
    windowsHide: true,
  })
  if (result.error) {
    console.error(`Failed to execute ${command}: ${result.error.message}`)
    return false
  }
  return result.status === 0
}

function isEnoentError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'
}

export function countBufferLines(buf: Buffer): number {
  if (buf.length === 0) return 0
  let newlines = 0
  let pos = buf.indexOf(0x0a, 0)
  while (pos !== -1) {
    newlines++
    pos = buf.indexOf(0x0a, pos + 1)
  }
  return buf[buf.length - 1] === 0x0a ? newlines : newlines + 1
}

function isAuditedFile(name: string, includeMarkdown: boolean): boolean {
  const isCode = CODE_EXT_RE.test(name)
  const isSkillDoc = includeMarkdown && MD_EXT_RE.test(name)
  if (!isCode && !isSkillDoc) return false
  return !EXCLUDED_TEST_RE.test(name) && !DTS_EXT_RE.test(name) && name !== 'test-manifest.ts'
}

export function checkFileLengths(rootDir = process.cwd()): FileLengthResult {
  const warnings: Array<{ path: string; lines: number }> = []
  const violations: Array<{ path: string; lines: number }> = []
  let scanned = 0

  const walk = (dir: string, includeMarkdown: boolean, isSrcDir: boolean): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err: unknown) {
      if (isEnoentError(err)) return
      throw err
    }

    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath, includeMarkdown, isSrcDir)
        continue
      }
      if (!entry.isFile() || !isAuditedFile(entry.name, includeMarkdown)) continue

      scanned++
      const buf = readFileSync(fullPath)
      const lines = countBufferLines(buf)
      if (lines > 500) {
        violations.push({ path: fullPath, lines })
      } else if (lines >= 451) {
        warnings.push({ path: fullPath, lines })
      }
      if (
        isSrcDir &&
        buf.includes(BUF_STARTS_WITH) &&
        (buf.includes(BUF_REALPATH) || buf.includes(BUF_PATH_RESOLVE)) &&
        PATH_STARTS_WITH_RE.test(buf.toString('utf-8'))
      ) {
        console.warn(
          `⚠️  Path boundary warning: prefer path.relative() over .startsWith() after path.resolve/realpathSync in ${fullPath}`,
        )
      }
    }
  }

  for (const { dir, includeMarkdown, isSrc } of WALK_TARGETS) {
    walk(join(rootDir, dir), includeMarkdown, isSrc)
  }

  if (warnings.length > 0) {
    console.log(
      `ℹ️  Advisory: ${String(warnings.length)} file(s) approaching 500-line ceiling (451–500 lines).`,
    )
  }

  for (const v of [...violations].sort((a, b) => b.lines - a.lines)) {
    console.error(`❌ File exceeds 500-line ceiling (${String(v.lines)} lines): ${v.path}`)
  }

  return { ok: violations.length === 0, scanned, warnings, violations }
}

export function loadHealthStatus(filePath: string): HealthStatus {
  const defaults: HealthStatus = { lintOk: false, typecheckOk: false, codeMapOk: false }
  let rawText: string
  try {
    rawText = readFileSync(filePath, 'utf-8')
  } catch (err: unknown) {
    if (isEnoentError(err)) return defaults
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`⚠️  Failed to read ${filePath}: ${msg}`)
    return defaults
  }

  try {
    const parsed: unknown = JSON.parse(rawText)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      console.warn(`⚠️  Ignoring non-object health status in ${filePath}`)
      return defaults
    }
    const lintVal: unknown = 'lintOk' in parsed ? parsed.lintOk : undefined
    const typecheckVal: unknown = 'typecheckOk' in parsed ? parsed.typecheckOk : undefined
    const codeMapVal: unknown = 'codeMapOk' in parsed ? parsed.codeMapOk : undefined
    return {
      lintOk: typeof lintVal === 'boolean' ? lintVal : false,
      typecheckOk: typeof typecheckVal === 'boolean' ? typecheckVal : false,
      codeMapOk: typeof codeMapVal === 'boolean' ? codeMapVal : false,
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`⚠️  Failed to parse ${filePath}: ${msg}`)
    return defaults
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const parsed = parseCliArgs(argv)
  if (!parsed.ok) {
    console.error(`❌ ${parsed.error}`)
    return 1
  }

  const testOutputDir = join(process.cwd(), '.test-output')
  const healthStatusFile = join(testOutputDir, 'health-status.json')
  const existing = loadHealthStatus(healthStatusFile)
  let lintOk = existing.lintOk
  let typecheckOk = existing.typecheckOk
  let codeMapOk = existing.codeMapOk
  let success = true

  mkdirSync(testOutputDir, { recursive: true })

  if (!parsed.target || parsed.target === 'lint') {
    console.log('Running lint...')
    const eslintArgs = parsed.noCache
      ? ['exec', 'eslint', 'src', 'scripts/', 'test-server/scripts/', '--concurrency', 'auto', '--no-cache']
      : ['exec', 'eslint', 'src', 'scripts/', 'test-server/scripts/', '--concurrency', 'auto', '--cache', '--cache-location', 'node_modules/.cache/eslintcache']
    const passed = runCommand('pnpm', eslintArgs)
    console.log('Checking file lengths (<= 500 lines)...')
    const lengthResult = checkFileLengths()
    lintOk = passed && lengthResult.ok
    if (!lintOk) success = false
  }

  if (!parsed.target || parsed.target === 'typecheck') {
    console.log('Running typecheck...')
    const passed = runCommand('pnpm', ['exec', 'tsgo', '--noEmit', '--tsBuildInfoFile', './node_modules/.cache/tsgo.tsconfig.tsbuildinfo'])
    typecheckOk = passed
    if (!passed) success = false
  }

  if (!parsed.target) {
    console.log('Running code-map generation...')
    codeMapOk = runCommand('pnpm', ['exec', 'tsx', 'scripts/update-code-map.ts'])
    if (!codeMapOk) success = false
  }

  const overallOk = lintOk && typecheckOk && codeMapOk
  console.log(success ? 'Checks passed!' : 'Checks failed!')
  writeFileSync(
    healthStatusFile,
    JSON.stringify({ ok: overallOk, lintOk, typecheckOk, codeMapOk, timestamp: Date.now() }, null, 2),
  )

  return success ? 0 : 1
}

const isEntrypoint = (() => {
  if (process.argv[1] === undefined) return false
  const argPath = resolve(process.argv[1])
  const modulePath = fileURLToPath(import.meta.url)
  return process.platform === 'win32'
    ? argPath.toLowerCase() === modulePath.toLowerCase()
    : argPath === modulePath
})()

if (isEntrypoint) {
  process.exitCode = main()
}
