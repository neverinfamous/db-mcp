import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const testOutputDir = join(process.cwd(), '.test-output')
const healthStatusFile = join(testOutputDir, 'health-status.json')

const target = process.argv[2] // 'lint', 'typecheck', or undefined for all

function runCommand(command: string, args: string[]): boolean {
    const fullCmd = [command, ...args].join(' ')
    const result = spawnSync(fullCmd, { stdio: 'inherit', shell: true })
    return result.status === 0
}

function checkFileLengths(): boolean {
    const warnings: { path: string; lines: number }[] = []
    const violations: { path: string; lines: number }[] = []

    const walk = (dir: string): void => {
        if (!existsSync(dir)) return
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const fullPath = join(dir, entry.name)
            if (/[/\\](vendor|node_modules|dist)[/\\]?/.test(fullPath)) continue
            if (entry.isDirectory()) {
                walk(fullPath)
            } else if (
                /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name) &&
                !/\.(test|spec)\./.test(entry.name)
            ) {
                const content = readFileSync(fullPath, 'utf-8')
                const segments = content.split(/\r?\n/)
                // [INVARIANT] A trailing newline does not start a new line (parity with editor/PowerShell counts).
                const lines = segments.at(-1) === '' ? segments.length - 1 : segments.length
                if (lines > 500) {
                    violations.push({ path: fullPath, lines })
                } else if (lines >= 451) {
                    warnings.push({ path: fullPath, lines })
                }
                if (
                    dir.startsWith('src') &&
                    /(?:realpathSync|path\.resolve)\([^)]*\)(?:(?!path\.relative)[\s\S]){0,120}\.startsWith\((?!['"]\.\.['"])/.test(
                        content
                    )
                ) {
                    console.warn(
                        `⚠️  Path boundary warning: prefer path.relative() over .startsWith() after path.resolve/realpathSync in ${fullPath}`
                    )
                }
            }
        }
    }

    walk('src')
    walk('scripts')

    if (warnings.length > 0) {
        console.log(
            `ℹ️  Advisory: ${String(warnings.length)} file(s) approaching 500-line ceiling (451–500 lines).`
        )
    }

    for (const v of violations.sort((a, b) => b.lines - a.lines)) {
        console.error(`❌ File exceeds 500-line ceiling (${String(v.lines)} lines): ${v.path}`)
    }

    return violations.length === 0
}

let lintOk = true
let typecheckOk = true

// Load existing state if available
if (existsSync(healthStatusFile)) {
    try {
        const existing = JSON.parse(readFileSync(healthStatusFile, 'utf-8')) as {
            lintOk?: boolean
            typecheckOk?: boolean
        }
        lintOk = existing.lintOk ?? true
        typecheckOk = existing.typecheckOk ?? true
    } catch {
        // ignore
    }
}

mkdirSync(testOutputDir, { recursive: true })

let success = true

if (!target || target === 'lint') {
    console.log('Running lint...')
    const passed = runCommand('pnpm', ['exec', 'eslint', 'src', '--concurrency', 'auto', '--cache', '--cache-location', 'node_modules/.cache/eslintcache'])
    console.log('Checking file lengths (<= 500 lines)...')
    const lengthsOk = checkFileLengths()
    lintOk = passed && lengthsOk
    if (!lintOk) success = false
}

if (!target || target === 'typecheck') {
    console.log('Running typecheck...')
    const passed = runCommand('pnpm', ['exec', 'tsgo', '--noEmit', '--tsBuildInfoFile', './node_modules/.cache/tsgo.tsconfig.tsbuildinfo'])
    typecheckOk = passed
    if (!passed) success = false
}

if (!target) {
    // Also run code-map if running all
    console.log('Running code-map generation...')
    const codeMapOk = runCommand('pnpm', ['exec', 'tsx', 'scripts/update-code-map.ts'])
    if (!codeMapOk) success = false
}

const overallOk = lintOk && typecheckOk

console.log(success ? 'Checks passed!' : 'Checks failed!')
writeFileSync(
    healthStatusFile,
    JSON.stringify({ ok: overallOk, lintOk, typecheckOk, timestamp: Date.now() }, null, 2)
)

if (!success) {
    process.exit(1)
}
