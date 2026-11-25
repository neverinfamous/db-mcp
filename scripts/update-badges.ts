import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "..");

const COVERAGE_BADGE_RE =
  /!\[Coverage\]\(https:\/\/img\.shields\.io\/badge\/Coverage-[0-9.]+[^)]*\.svg\)/g;
const E2E_BADGE_RE = /!\[E2E\]\(https:\/\/img\.shields\.io\/badge\/E2E-[^)]+\)/g;
const LICENSE_BADGE_RE = /(\[!\[License: MIT\][^)]+\))/;
const TARGET_DOC_FILES = ["README.md", "DOCKER_README.md"] as const;

export type ParsedBadgeArgs =
  | { ok: true; strict: boolean; noCommit: boolean }
  | { ok: false; error: string };

export type MetricReadResult<T> =
  | { status: "ok"; data: T }
  | { status: "missing" }
  | { status: "invalid"; error: string };

export interface CoverageMetric {
  linesPct: number;
  color: string;
}

export interface PlaywrightStats {
  passing: number;
  skipped: number;
}

export interface BadgeApplyOptions {
  coverageBadge?: string | undefined;
  e2eBadge?: string | undefined;
}

export interface BadgeApplyResult {
  content: string;
  changed: boolean;
  missingCoverageAnchor: boolean;
}

type CommitRunner =
  | { readonly kind: "tsx"; readonly cli: string; readonly script: string }
  | { readonly kind: "bun"; readonly script: string };

export type ExecRunner = (
  cmd: string,
  args: readonly string[],
  cwd: string,
) => void;

export interface UpdateBadgesOptions {
  rootDir?: string | undefined;
  argv?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  execFn?: ExecRunner | undefined;
}

export function parseCliArgs(argv: readonly string[]): ParsedBadgeArgs {
  let strict = false;
  let noCommit = false;

  for (const arg of argv) {
    if (arg.trim() === "") {
      return {
        ok: false,
        error: 'Blank argument is not allowed. Supported flags: "--strict", "--no-commit".',
      };
    }
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--no-commit") {
      noCommit = true;
      continue;
    }
    return {
      ok: false,
      error: `Unknown argument "${arg}". Supported flags: "--strict", "--no-commit".`,
    };
  }

  return { ok: true, strict, noCommit };
}

export function getBadgeColor(percentage: number): string {
  if (percentage >= 95) return "brightgreen";
  if (percentage >= 85) return "green";
  if (percentage >= 75) return "yellowgreen";
  if (percentage >= 65) return "yellow";
  if (percentage >= 50) return "orange";
  return "red";
}

function isEnoentError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function readCoverageMetric(summaryPath: string): MetricReadResult<CoverageMetric> {
  let rawText: string;
  try {
    rawText = fs.readFileSync(summaryPath, "utf-8");
  } catch (err: unknown) {
    if (isEnoentError(err)) return { status: "missing" };
    return {
      status: "invalid",
      error: `Failed to read coverage summary at ${summaryPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: unknown) {
    return {
      status: "invalid",
      error: `Invalid JSON in ${summaryPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainRecord(parsed) || !isPlainRecord(parsed["total"]) || !isPlainRecord(parsed["total"]["lines"])) {
    return { status: "invalid", error: `Missing total.lines in ${summaryPath}` };
  }

  const pct = parsed["total"]["lines"]["pct"];
  if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) {
    return {
      status: "invalid",
      error: `Invalid coverage percentage in ${summaryPath}: expected number 0..100`,
    };
  }

  return { status: "ok", data: { linesPct: pct, color: getBadgeColor(pct) } };
}

export function readPlaywrightStats(playwrightPath: string): MetricReadResult<PlaywrightStats> {
  let rawText: string;
  try {
    rawText = fs.readFileSync(playwrightPath, "utf-8");
  } catch (err: unknown) {
    if (isEnoentError(err)) return { status: "missing" };
    return {
      status: "invalid",
      error: `Failed to read Playwright results at ${playwrightPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: unknown) {
    return {
      status: "invalid",
      error: `Invalid JSON in ${playwrightPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainRecord(parsed) || !isPlainRecord(parsed["stats"])) {
    return { status: "invalid", error: `Missing stats object in ${playwrightPath}` };
  }

  const expected = parsed["stats"]["expected"] ?? 0;
  const skipped = parsed["stats"]["skipped"] ?? 0;
  if (
    typeof expected !== "number" ||
    !Number.isSafeInteger(expected) ||
    expected < 0 ||
    typeof skipped !== "number" ||
    !Number.isSafeInteger(skipped) ||
    skipped < 0
  ) {
    return {
      status: "invalid",
      error: `Invalid Playwright expected/skipped counts in ${playwrightPath}`,
    };
  }

  return { status: "ok", data: { passing: expected, skipped } };
}

function applyCoverageBadge(
  content: string,
  coverageBadge: string,
): { content: string; changed: boolean; missingAnchor: boolean } {
  COVERAGE_BADGE_RE.lastIndex = 0;
  if (COVERAGE_BADGE_RE.test(content)) {
    COVERAGE_BADGE_RE.lastIndex = 0;
    return {
      content: content.replace(COVERAGE_BADGE_RE, coverageBadge),
      changed: true,
      missingAnchor: false,
    };
  }
  if (LICENSE_BADGE_RE.test(content)) {
    return {
      content: content.replace(LICENSE_BADGE_RE, `$1 ${coverageBadge}`),
      changed: true,
      missingAnchor: false,
    };
  }
  return { content, changed: false, missingAnchor: true };
}

function applyE2eBadge(
  content: string,
  e2eBadge: string,
  coverageBadge: string | undefined,
): { content: string; changed: boolean } {
  E2E_BADGE_RE.lastIndex = 0;
  if (E2E_BADGE_RE.test(content)) {
    E2E_BADGE_RE.lastIndex = 0;
    return { content: content.replace(E2E_BADGE_RE, e2eBadge), changed: true };
  }
  if (coverageBadge && content.includes(coverageBadge)) {
    return {
      content: content.replace(coverageBadge, `${coverageBadge} ${e2eBadge}`),
      changed: true,
    };
  }
  if (LICENSE_BADGE_RE.test(content)) {
    return {
      content: content.replace(LICENSE_BADGE_RE, `$1 ${e2eBadge}`),
      changed: true,
    };
  }
  return { content, changed: false };
}

export function applyBadgesToContent(
  rawContent: string,
  options: BadgeApplyOptions,
): BadgeApplyResult {
  const originalNormalized = rawContent.replace(/\r\n/g, "\n");
  let updated = originalNormalized;
  let missingCoverageAnchor = false;

  if (options.coverageBadge) {
    const covResult = applyCoverageBadge(updated, options.coverageBadge);
    updated = covResult.content;
    missingCoverageAnchor = covResult.missingAnchor;
  }

  if (options.e2eBadge) {
    const e2eResult = applyE2eBadge(updated, options.e2eBadge, options.coverageBadge);
    updated = e2eResult.content;
  }

  return {
    content: updated,
    changed: updated !== originalNormalized,
    missingCoverageAnchor,
  };
}

/**
 * Resolve commit wrapper path-neutrally across local `scripts/commit.ts`,
 * local `.agents/scripts/commit.ts`, or sibling `.agents/scripts/commit.ts`.
 */
function resolveCommitRunner(rootDir: string): CommitRunner | null {
  const localScriptsCommit = path.join(rootDir, "scripts", "commit.ts");
  const tsxCli = path.join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
  if (fs.existsSync(localScriptsCommit) && fs.existsSync(tsxCli)) {
    return { kind: "tsx", cli: tsxCli, script: localScriptsCommit };
  }

  const localAgentsCommit = path.join(rootDir, ".agents", "scripts", "commit.ts");
  if (fs.existsSync(localAgentsCommit)) {
    return { kind: "bun", script: localAgentsCommit };
  }

  const parentDir = path.dirname(rootDir);
  try {
    const siblings = fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const sibling of siblings) {
      const candidate = path.join(parentDir, sibling, ".agents", "scripts", "commit.ts");
      if (fs.existsSync(candidate)) {
        return { kind: "bun", script: candidate };
      }
    }
  } catch {
    // Ignore unreadable parent directory and fall back to standard git commit
  }

  return null;
}

function defaultExecRunner(cmd: string, args: readonly string[], cwd: string): void {
  execFileSync(cmd, [...args], { stdio: "inherit", cwd, windowsHide: true });
}

export function commitUpdatedBadges(
  rootDir: string,
  updatedFiles: readonly string[],
  execFn: ExecRunner = defaultExecRunner,
): boolean {
  if (updatedFiles.length === 0) return true;

  console.log(`\nAuto-committing badge updates for: ${updatedFiles.join(", ")}`);
  const runner = resolveCommitRunner(rootDir);
  const sharedCommitArgs = [
    "--cwd",
    rootDir,
    "--msg",
    "chore(docs): update test badges",
    "--impact",
    "0.1",
    "--confidence",
    "1.0",
    "--validation",
    "none",
    "--no-history",
    ...updatedFiles.flatMap((f) => ["--add", f]),
  ];

  try {
    if (runner?.kind === "tsx") {
      execFn(process.execPath, [runner.cli, runner.script, ...sharedCommitArgs], rootDir);
    } else if (runner?.kind === "bun") {
      execFn("bun", [runner.script, ...sharedCommitArgs], rootDir);
    } else {
      execFn(
        "git",
        ["commit", "-m", "chore(docs): update test badges", "--", ...updatedFiles],
        rootDir,
      );
    }
    console.log("Successfully auto-committed badge updates.");
    return true;
  } catch (err: unknown) {
    console.error(
      "Failed to auto-commit badge updates:",
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

function updateDocFiles(
  rootDir: string,
  applyOpts: BadgeApplyOptions,
  isStrict: boolean,
): { updatedFiles: string[]; failed: boolean } {
  const updatedFiles: string[] = [];
  let failed = false;

  for (const file of TARGET_DOC_FILES) {
    const filePath = path.join(rootDir, file);
    let rawContent: string;
    try {
      rawContent = fs.readFileSync(filePath, "utf-8");
    } catch (err: unknown) {
      if (isEnoentError(err)) continue;
      console.error(
        `Failed to read ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
      failed = true;
      continue;
    }

    const result = applyBadgesToContent(rawContent, applyOpts);
    if (result.missingCoverageAnchor) {
      console.warn(`Could not find anchor to insert coverage badge in ${file}`);
      if (isStrict) failed = true;
    }

    if (result.changed) {
      try {
        fs.writeFileSync(filePath, result.content, "utf-8");
        updatedFiles.push(file);
        console.log(`Updated badges in ${file}`);
      } catch (err: unknown) {
        console.error(
          `Failed to write ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
        failed = true;
      }
    } else {
      console.log(`Badges in ${file} are already up-to-date.`);
    }
  }

  return { updatedFiles, failed };
}

export function updateBadges(options: UpdateBadgesOptions = {}): number {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    console.error(`❌ ${parsed.error}`);
    return 1;
  }

  const isStrict = Boolean(env["GITHUB_ACTIONS"]) || parsed.strict;
  const summaryPath = path.join(rootDir, ".test-output", "coverage", "coverage-summary.json");
  const playwrightPath = path.join(rootDir, ".test-output", "playwright-results.json");

  const covRes = readCoverageMetric(summaryPath);
  const pwRes = readPlaywrightStats(playwrightPath);
  let failed = false;

  if (covRes.status === "missing") {
    console.warn(`Coverage summary not found at ${summaryPath}`);
    if (isStrict) {
      console.error("Strict mode active: Failing because coverage summary is missing.");
      return 1;
    }
  } else if (covRes.status === "invalid") {
    console.error(covRes.error);
    failed = true;
  } else {
    console.log(`Coverage summary: ${covRes.data.linesPct}% (${covRes.data.color})`);
  }

  if (pwRes.status === "missing") {
    console.warn(`Playwright results not found at ${playwrightPath}`);
  } else if (pwRes.status === "invalid") {
    console.error(pwRes.error);
    failed = true;
  } else {
    console.log(
      `Playwright E2E summary: ${pwRes.data.passing} passing, ${pwRes.data.skipped} skipped`,
    );
  }

  if (failed) return 1;

  const coverageBadge =
    covRes.status === "ok"
      ? `![Coverage](https://img.shields.io/badge/Coverage-${covRes.data.linesPct}%25-${covRes.data.color}.svg)`
      : undefined;
  const e2eBadge =
    pwRes.status === "ok"
      ? `![E2E](https://img.shields.io/badge/E2E-${pwRes.data.passing}%20passing%20%C2%B7%20${pwRes.data.skipped}%20skipped-blue.svg)`
      : undefined;

  const docResult = updateDocFiles(rootDir, { coverageBadge, e2eBadge }, isStrict);
  if (docResult.failed) return 1;

  if (!env["GITHUB_ACTIONS"] && !parsed.noCommit && docResult.updatedFiles.length > 0) {
    const committed = commitUpdatedBadges(rootDir, docResult.updatedFiles, options.execFn);
    if (!committed) return 1;
  }

  return 0;
}

const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === __filename;

if (isEntrypoint) {
  process.exitCode = updateBadges();
}
