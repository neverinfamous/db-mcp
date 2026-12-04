import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitUpdatedBadges, type ExecRunner } from "./update-badges-commit.js";
import {
  countE2eSpecFiles,
  getBadgeColor,
  isEnoentError,
  isPartialPlaywrightRun,
  readCoverageMetric,
  readPlaywrightStats,
  type CoverageMetric,
  type MetricReadResult,
  type PlaywrightProjectConfig,
  type PlaywrightRunConfig,
  type PlaywrightStats,
} from "./update-badges-metrics.js";

export {
  countE2eSpecFiles,
  getBadgeColor,
  isPartialPlaywrightRun,
  readCoverageMetric,
  readPlaywrightStats,
  type CoverageMetric,
  type ExecRunner,
  type MetricReadResult,
  type PlaywrightProjectConfig,
  type PlaywrightRunConfig,
  type PlaywrightStats,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "..");

const COVERAGE_BADGE_RE =
  /!\[Coverage\]\(https:\/\/img\.shields\.io\/badge\/Coverage-[0-9.]+[^)]*\.svg\)/g;
const E2E_BADGE_RE = /!\[E2E\]\(https:\/\/img\.shields\.io\/badge\/E2E-[^)]+\)/g;
const LICENSE_ANCHOR_RE = /(\[!\[License: MIT\]\([^)]+\)\]\([^)]+\))/;
const CRLF_RE = /\r\n/g;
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

function updateDocFiles(
  rootDir: string,
  applyOpts: BadgeApplyOptions,
  isStrict: boolean,
): { updatedFiles: string[]; failed: boolean } {
  const updatedFiles: string[] = [];
  let failed = false;

  for (const file of TARGET_DOC_FILES) {
    const filePath = path.join(rootDir, file);
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    let fd: number;
    try {
      fd = fs.openSync(filePath, openFlags);
    } catch (err: unknown) {
      if (isEnoentError(err)) continue;
      if (err instanceof Error && "code" in err && err.code === "ELOOP") {
        console.error(`Failed updating ${file}: target is a symlink or non-regular file.`);
        failed = true;
        continue;
      }
      console.error(`Failed to read ${file}: ${err instanceof Error ? err.message : String(err)}`);
      failed = true;
      continue;
    }

    let rawContent: string;
    try {
      const fileStat = fs.fstatSync(fd);
      if (!fileStat.isFile()) {
        console.error(`Failed updating ${file}: target is a symlink or non-regular file.`);
        failed = true;
        continue;
      }
      rawContent = fs.readFileSync(fd, "utf-8");
    } catch (err: unknown) {
      if (isEnoentError(err)) continue;
      console.error(`Failed to read ${file}: ${err instanceof Error ? err.message : String(err)}`);
      failed = true;
      continue;
    } finally {
      fs.closeSync(fd);
    }

    const result = applyBadgesToContent(rawContent, applyOpts);
    if (result.missingCoverageAnchor) {
      console.warn(`Could not find anchor to insert coverage badge in ${file}`);
      if (isStrict) failed = true;
    }

    if (result.changed) {
      const tmpPath = `${filePath}.tmp.${String(process.pid)}`;
      try {
        fs.writeFileSync(tmpPath, result.content, { encoding: "utf-8", flag: "wx" });
        fs.renameSync(tmpPath, filePath);
        updatedFiles.push(file);
        console.log(`Updated badges in ${file}`);
      } catch (err: unknown) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors if temp file was never created
        }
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
      ? countE2eSpecFiles(path.join(rootDir, "tests", "e2e"), pwRes.data.config?.projects)
      : 0;
  if (isPartialPlaywrightRun(pwRes.data, rootDir, allowPartial, totalSpecs)) {
    const executedSpecs = pwRes.data.suites?.length ?? 0;
    console.warn(
      `Skipping E2E badge update: partial Playwright run (${String(executedSpecs)}/${String(totalSpecs)} specs). Pass --allow-partial to override.`,
    );
    return { failed: false };
  }
  if (pwRes.data.unexpected > 0) {
    console.error(
      `Playwright E2E run failed: ${String(pwRes.data.unexpected)} unexpected failure(s).`,
    );
    return { failed: true };
  }
  const flakySuffix =
    pwRes.data.flaky > 0 ? `, ${String(pwRes.data.flaky)} flaky` : "";
  console.log(
    `Playwright E2E summary: ${String(pwRes.data.passing)} passing, ${String(pwRes.data.skipped)} skipped${flakySuffix}`,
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
