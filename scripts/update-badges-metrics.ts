import fs from "node:fs";
import path from "node:path";

const SPEC_FILE_EXT_RE = /\.(spec|test)\.(?:[cm]?[jt]sx?)$/i;
const REGEX_LITERAL_RE = /^\/(.+)\/([a-z]*)$/;
const MAX_BADGE_JSON_BYTES = 5 * 1024 * 1024;

export type MetricReadResult<T> =
  | { status: "ok"; data: T }
  | { status: "missing" }
  | { status: "invalid"; error: string };

export interface CoverageMetric {
  linesPct: number;
  color: string;
}

export interface PlaywrightProjectConfig {
  testIgnore?: readonly string[] | undefined;
}

export interface PlaywrightRunConfig {
  projects?: readonly PlaywrightProjectConfig[] | undefined;
  filteredProjectCount?: number | undefined;
  hasActiveFilter?: boolean | undefined;
}

export interface PlaywrightStats {
  passing: number;
  skipped: number;
  unexpected: number;
  flaky: number;
  suites?: readonly unknown[] | undefined;
  config?: PlaywrightRunConfig | undefined;
}

export function getBadgeColor(percentage: number): string {
  if (percentage >= 95) return "brightgreen";
  if (percentage >= 85) return "green";
  if (percentage >= 75) return "yellowgreen";
  if (percentage >= 65) return "yellow";
  if (percentage >= 50) return "orange";
  return "red";
}

export function isEnoentError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function readOptionalJsonFile(
  filePath: string,
): { status: "ok"; text: string } | { status: "missing" } | { status: "invalid"; error: string } {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd: number;
  try {
    fd = fs.openSync(filePath, openFlags);
  } catch (err: unknown) {
    if (isEnoentError(err)) return { status: "missing" };
    if (err instanceof Error && "code" in err && err.code === "ELOOP") {
      return { status: "invalid", error: `Refusing to read symlink or non-regular JSON file: ${filePath}` };
    }
    return {
      status: "invalid",
      error: `Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      return { status: "invalid", error: `Refusing to read symlink or non-regular JSON file: ${filePath}` };
    }
    if (st.size > MAX_BADGE_JSON_BYTES) {
      return {
        status: "invalid",
        error: `Refusing to read oversized JSON file (${String(st.size)} bytes): ${filePath}`,
      };
    }
    const raw = fs.readFileSync(fd, "utf-8");
    return { status: "ok", text: raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw };
  } catch (err: unknown) {
    if (isEnoentError(err)) return { status: "missing" };
    return {
      status: "invalid",
      error: `Failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    fs.closeSync(fd);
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

function parsePlaywrightRunConfig(rawConfig: unknown): PlaywrightRunConfig | undefined {
  if (!isPlainRecord(rawConfig)) return undefined;

  const projects: PlaywrightProjectConfig[] = [];
  if (Array.isArray(rawConfig["projects"])) {
    for (const proj of rawConfig["projects"]) {
      if (!isPlainRecord(proj)) continue;
      const ignores = Array.isArray(proj["testIgnore"])
        ? proj["testIgnore"].filter((item): item is string => typeof item === "string")
        : undefined;
      projects.push(ignores !== undefined ? { testIgnore: ignores } : {});
    }
  }

  const filteredProjectCount = Array.isArray(rawConfig["filteredProjects"])
    ? rawConfig["filteredProjects"].length
    : undefined;

  const grepVal = rawConfig["grep"];
  const hasNonEmptyGrep =
    typeof grepVal === "string"
      ? grepVal.length > 0
      : isPlainRecord(grepVal) && Object.keys(grepVal).length > 0;
  const hasActiveFilter =
    rawConfig["shard"] != null || rawConfig["grepInvert"] != null || hasNonEmptyGrep;

  return {
    ...(projects.length > 0 ? { projects } : {}),
    ...(filteredProjectCount !== undefined ? { filteredProjectCount } : {}),
    hasActiveFilter,
  };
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
  const unexpected = parsed["stats"]["unexpected"] ?? 0;
  const flaky = parsed["stats"]["flaky"] ?? 0;
  const counts = [expected, skipped, unexpected, flaky];
  if (
    counts.some(
      (n) => typeof n !== "number" || !Number.isSafeInteger(n) || n < 0,
    )
  ) {
    return {
      status: "invalid",
      error: `Invalid Playwright expected/skipped/unexpected/flaky counts in ${playwrightPath}`,
    };
  }

  const config = parsePlaywrightRunConfig(parsed["config"]);
  return {
    status: "ok",
    data: {
      passing: Number(expected),
      skipped: Number(skipped),
      unexpected: Number(unexpected),
      flaky: Number(flaky),
      ...(suitesRaw !== undefined ? { suites: suitesRaw } : {}),
      ...(config !== undefined ? { config } : {}),
    },
  };
}

function compileTestIgnoreMatcher(pattern: string): (relPosixPath: string) => boolean {
  const literalMatch = REGEX_LITERAL_RE.exec(pattern);
  if (literalMatch !== null) {
    const body = literalMatch[1] ?? "";
    const flags = (literalMatch[2] ?? "").replace(/[gy]/g, "");
    try {
      const re = new RegExp(body, flags);
      return (relPosixPath: string) => re.test(relPosixPath);
    } catch {
      return () => false;
    }
  }
  return (relPosixPath: string) =>
    relPosixPath === pattern || relPosixPath.endsWith(`/${pattern}`);
}

export function countE2eSpecFiles(
  e2eDir: string,
  projects?: readonly PlaywrightProjectConfig[],
): number {
  const rootStat = fs.lstatSync(e2eDir, { throwIfNoEntry: false });
  if (rootStat === undefined || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return 0;

  const relPaths: string[] = [];
  const stack: string[] = [e2eDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && SPEC_FILE_EXT_RE.test(entry.name)) {
        relPaths.push(path.relative(e2eDir, fullPath).replaceAll("\\", "/"));
      }
    }
  }

  if (projects === undefined || projects.length === 0) {
    return relPaths.length;
  }

  const projectMatchers = projects.map((proj) =>
    (proj.testIgnore ?? []).map((pat) => compileTestIgnoreMatcher(pat)),
  );
  return relPaths.filter((relPath) =>
    projectMatchers.some((matchers) => !matchers.some((fn) => fn(relPath))),
  ).length;
}

export function isPartialPlaywrightRun(
  pw: {
    suites?: readonly unknown[] | undefined;
    config?: PlaywrightRunConfig | undefined;
  },
  rootDir: string,
  allowPartial = false,
  totalSpecsOverride?: number,
): boolean {
  if (allowPartial || pw.suites === undefined) return false;
  const cfg = pw.config;
  if (cfg?.hasActiveFilter) return true;
  if (
    cfg?.projects !== undefined &&
    cfg.filteredProjectCount !== undefined &&
    cfg.filteredProjectCount < cfg.projects.length
  ) {
    return true;
  }
  const totalSpecs =
    totalSpecsOverride ?? countE2eSpecFiles(path.join(rootDir, "tests", "e2e"), cfg?.projects);
  return totalSpecs > 0 && pw.suites.length < totalSpecs;
}
