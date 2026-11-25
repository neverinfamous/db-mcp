import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitUpdatedBadges, type ExecRunner } from "./update-badges-commit.js";

export type { ExecRunner };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "..");

const COVERAGE_BADGE_RE =
  /!\[Coverage\]\(https:\/\/img\.shields\.io\/badge\/Coverage-[0-9.]+[^)]*\.svg\)/g;
const E2E_BADGE_RE = /!\[E2E\]\(https:\/\/img\.shields\.io\/badge\/E2E-[^)]+\)/g;
const LICENSE_ANCHOR_RE = /(\[!\[License: MIT\]\([^)]+\)\]\([^)]+\))/;
const SPEC_FILE_EXT_RE = /\.(spec|test)\.(?:[cm]?[jt]sx?)$/i;
const CRLF_RE = /\r\n/g;
const MAX_BADGE_JSON_BYTES = 5 * 1024 * 1024;
const TARGET_DOC_FILES = ["README.md", "DOCKER_README.md"] as const;

export type ParsedBadgeArgs =
  | {
      ok: true;
      strict: boolean;
      noCommit: boolean;
      coverageOnly: boolean;
      e2eOnly: boolean;
      allowPartial: boolean;
    }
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
  suites?: readonly unknown[] | undefined;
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

export interface UpdateBadgesOptions {
  rootDir?: string | undefined;
  argv?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  execFn?: ExecRunner | undefined;
}

export function parseCliArgs(argv: readonly string[]): ParsedBadgeArgs {
  let strict = false;
  let noCommit = false;
  let coverageOnly = false;
  let e2eOnly = false;
  let allowPartial = false;

  for (const arg of argv) {
    if (arg.trim() === "") {
      return {
        ok: false,
        error:
          'Blank argument is not allowed. Supported flags: "--strict", "--no-commit", "--coverage-only", "--e2e-only", "--allow-partial".',
      };
    }
    if (arg === "--strict") strict = true;
    else if (arg === "--no-commit") noCommit = true;
    else if (arg === "--coverage-only") coverageOnly = true;
    else if (arg === "--e2e-only") e2eOnly = true;
    else if (arg === "--allow-partial") allowPartial = true;
    else {
      return {
        ok: false,
        error: `Unknown argument "${arg}". Supported flags: "--strict", "--no-commit", "--coverage-only", "--e2e-only", "--allow-partial".`,
      };
    }
  }

  return { ok: true, strict, noCommit, coverageOnly, e2eOnly, allowPartial };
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

function readOptionalJsonFile(
  filePath: string,
): { status: "ok"; text: string } | { status: "missing" } | { status: "invalid"; error: string } {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (st === undefined) return { status: "missing" };
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: "invalid", error: `Refusing to read symlink or non-regular JSON file: ${filePath}` };
  }
  if (st.size > MAX_BADGE_JSON_BYTES) {
    return {
      status: "invalid",
      error: `Refusing to read oversized JSON file (${String(st.size)} bytes): ${filePath}`,
    };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return { status: "ok", text: raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw };
  } catch (err: unknown) {
    if (isEnoentError(err)) return { status: "missing" };
    return {
      status: "invalid",
      error: `Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function readCoverageMetric(summaryPath: string): MetricReadResult<CoverageMetric> {
  const fileRes = readOptionalJsonFile(summaryPath);
  if (fileRes.status !== "ok") return fileRes;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fileRes.text);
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
  const fileRes = readOptionalJsonFile(playwrightPath);
  if (fileRes.status !== "ok") return fileRes;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fileRes.text);
  } catch (err: unknown) {
    return {
      status: "invalid",
      error: `Invalid JSON in ${playwrightPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isPlainRecord(parsed) || !isPlainRecord(parsed["stats"])) {
    return { status: "invalid", error: `Missing stats object in ${playwrightPath}` };
  }

  const suitesRaw = parsed["suites"];
  if (suitesRaw !== undefined && !Array.isArray(suitesRaw)) {
    return { status: "invalid", error: `Invalid suites array in ${playwrightPath}` };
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

  return {
    status: "ok",
    data: {
      passing: expected,
      skipped,
      ...(suitesRaw !== undefined ? { suites: suitesRaw } : {}),
    },
  };
}

function replaceAllRegexSinglePass(
  content: string,
  re: RegExp,
  replacement: string,
): { content: string; matched: boolean; changed: boolean } {
  re.lastIndex = 0;
  let matched = false;
  let out = "";
  let lastPos = 0;
  let match = re.exec(content);
  while (match !== null) {
    matched = true;
    if (match[0] !== replacement) {
      out += content.slice(lastPos, match.index) + replacement;
      lastPos = match.index + match[0].length;
    }
    if (match[0].length === 0) re.lastIndex += 1;
    match = re.exec(content);
  }
  if (lastPos === 0) return { content, matched, changed: false };
  return { content: out + content.slice(lastPos), matched, changed: true };
}

function insertAfterIndex(content: string, insertAt: number, badge: string): string {
  return `${content.slice(0, insertAt)} ${badge}${content.slice(insertAt)}`;
}

function applySingleBadge(
  content: string,
  re: RegExp,
  badge: string,
  afterBadge?: string,
): { content: string; missingAnchor: boolean } {
  const existing = replaceAllRegexSinglePass(content, re, badge);
  if (existing.matched) return { content: existing.content, missingAnchor: false };
  if (afterBadge !== undefined && afterBadge.length > 0) {
    const idx = content.indexOf(afterBadge);
    if (idx !== -1) {
      return { content: insertAfterIndex(content, idx + afterBadge.length, badge), missingAnchor: false };
    }
  }
  const anchorMatch = LICENSE_ANCHOR_RE.exec(content);
  if (anchorMatch !== null) {
    return {
      content: insertAfterIndex(content, anchorMatch.index + anchorMatch[0].length, badge),
      missingAnchor: false,
    };
  }
  return { content, missingAnchor: true };
}

export function applyBadgesToContent(
  rawContent: string,
  options: BadgeApplyOptions,
): BadgeApplyResult {
  const originalNormalized = rawContent.includes("\r") ? rawContent.replace(CRLF_RE, "\n") : rawContent;
  let updated = originalNormalized;
  let missingCoverageAnchor = false;

  if (options.coverageBadge) {
    const covRes = applySingleBadge(updated, COVERAGE_BADGE_RE, options.coverageBadge);
    updated = covRes.content;
    missingCoverageAnchor = covRes.missingAnchor;
  }

  if (options.e2eBadge) {
    updated = applySingleBadge(updated, E2E_BADGE_RE, options.e2eBadge, options.coverageBadge).content;
  }

  return {
    content: updated,
    changed: updated !== originalNormalized,
    missingCoverageAnchor,
  };
}

export function countE2eSpecFiles(e2eDir: string): number {
  const rootStat = fs.lstatSync(e2eDir, { throwIfNoEntry: false });
  if (rootStat === undefined || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return 0;
  let count = 0;
  const stack: string[] = [e2eDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile() && SPEC_FILE_EXT_RE.test(entry.name)) {
        count += 1;
      }
    }
  }
  return count;
}

export function isPartialPlaywrightRun(
  pw: { suites?: readonly unknown[] | undefined },
  rootDir: string,
  allowPartial = false,
  totalSpecsOverride?: number,
): boolean {
  if (allowPartial || pw.suites === undefined) return false;
  const totalSpecs = totalSpecsOverride ?? countE2eSpecFiles(path.join(rootDir, "tests", "e2e"));
  return totalSpecs > 0 && pw.suites.length < totalSpecs;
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
    const fileStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (fileStat === undefined) continue;
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      console.error(`Failed updating ${file}: target is a symlink or non-regular file.`);
      failed = true;
      continue;
    }

    let rawContent: string;
    try {
      rawContent = fs.readFileSync(filePath, "utf-8");
    } catch (err: unknown) {
      if (isEnoentError(err)) continue;
      console.error(`Failed to read ${file}: ${err instanceof Error ? err.message : String(err)}`);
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
        console.error(`Failed to write ${file}: ${err instanceof Error ? err.message : String(err)}`);
        failed = true;
      }
    } else {
      console.log(`Badges in ${file} are already up-to-date.`);
    }
  }

  return { updatedFiles, failed };
}

function resolveCoverageBadge(
  summaryPath: string,
  isStrict: boolean,
): { badge?: string | undefined; failed: boolean } {
  const covRes = readCoverageMetric(summaryPath);
  if (covRes.status === "missing") {
    console.warn(`Coverage summary not found at ${summaryPath}`);
    if (isStrict) console.error("Strict mode active: Failing because coverage summary is missing.");
    return { failed: isStrict };
  }
  if (covRes.status === "invalid") {
    console.error(covRes.error);
    return { failed: true };
  }
  console.log(`Coverage summary: ${String(covRes.data.linesPct)}% (${covRes.data.color})`);
  return {
    badge: `![Coverage](https://img.shields.io/badge/Coverage-${String(covRes.data.linesPct)}%25-${covRes.data.color}.svg)`,
    failed: false,
  };
}

function resolveE2eBadge(
  playwrightPath: string,
  rootDir: string,
  allowPartial: boolean,
): { badge?: string | undefined; failed: boolean } {
  const pwRes = readPlaywrightStats(playwrightPath);
  if (pwRes.status === "missing") {
    console.warn(`Playwright results not found at ${playwrightPath}`);
    return { failed: false };
  }
  if (pwRes.status === "invalid") {
    console.error(pwRes.error);
    return { failed: true };
  }
  const totalSpecs =
    !allowPartial && pwRes.data.suites !== undefined
      ? countE2eSpecFiles(path.join(rootDir, "tests", "e2e"))
      : 0;
  if (isPartialPlaywrightRun(pwRes.data, rootDir, allowPartial, totalSpecs)) {
    const executedSpecs = pwRes.data.suites?.length ?? 0;
    console.warn(
      `Skipping E2E badge update: partial Playwright run (${String(executedSpecs)}/${String(totalSpecs)} specs). Pass --allow-partial to override.`,
    );
    return { failed: false };
  }
  console.log(
    `Playwright E2E summary: ${String(pwRes.data.passing)} passing, ${String(pwRes.data.skipped)} skipped`,
  );
  return {
    badge: `![E2E](https://img.shields.io/badge/E2E-${String(pwRes.data.passing)}%20passing%20%C2%B7%20${String(pwRes.data.skipped)}%20skipped-blue.svg)`,
    failed: false,
  };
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
  const includeCoverage = !parsed.e2eOnly || parsed.coverageOnly;
  const includeE2e = !parsed.coverageOnly || parsed.e2eOnly;

  const cov = includeCoverage
    ? resolveCoverageBadge(path.join(rootDir, ".test-output", "coverage", "coverage-summary.json"), isStrict)
    : { failed: false };
  const e2e = includeE2e
    ? resolveE2eBadge(path.join(rootDir, ".test-output", "playwright-results.json"), rootDir, parsed.allowPartial)
    : { failed: false };

  if (cov.failed || e2e.failed) return 1;

  const docResult = updateDocFiles(rootDir, { coverageBadge: cov.badge, e2eBadge: e2e.badge }, isStrict);
  if (docResult.failed) return 1;

  if (!env["GITHUB_ACTIONS"] && !parsed.noCommit && docResult.updatedFiles.length > 0) {
    if (!commitUpdatedBadges(rootDir, docResult.updatedFiles, options.execFn)) return 1;
  }

  return 0;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined || entry.length === 0) return false;
  const norm = (p: string): string =>
    process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
  return norm(entry) === norm(__filename);
}

if (isMainModule()) {
  process.exitCode = updateBadges();
}
