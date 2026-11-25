import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyBadgesToContent,
  parseCliArgs,
  readCoverageMetric,
  readPlaywrightStats,
  updateBadges,
} from "../../scripts/update-badges.js";

function createTempRepo(): string {
  return mkdtempSync(join(tmpdir(), "db-mcp-update-badges-"));
}

function writeCoverageJson(root: string, payload: unknown): void {
  const dir = join(root, ".test-output", "coverage");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "coverage-summary.json"),
    typeof payload === "string" ? payload : JSON.stringify(payload),
  );
}

function writePlaywrightJson(root: string, payload: unknown): void {
  const dir = join(root, ".test-output");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "playwright-results.json"),
    typeof payload === "string" ? payload : JSON.stringify(payload),
  );
}

describe("scripts/update-badges.ts", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("parseCliArgs", () => {
    it("accepts empty, --strict, and --no-commit", () => {
      expect(parseCliArgs([])).toEqual({ ok: true, strict: false, noCommit: false });
      expect(parseCliArgs(["--strict"])).toEqual({ ok: true, strict: true, noCommit: false });
      expect(parseCliArgs(["--strict", "--no-commit"])).toEqual({
        ok: true,
        strict: true,
        noCommit: true,
      });
    });

    it("rejects blank arguments, unknown flags, and positional args", () => {
      expect(parseCliArgs([""])).toMatchObject({ ok: false });
      expect(parseCliArgs(["--unknown"])).toMatchObject({ ok: false });
      expect(parseCliArgs(["README.md"])).toMatchObject({ ok: false });
    });
  });

  describe("metric readers", () => {
    it("validates coverage percentages and Playwright integer stats", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      const covPath = join(root, ".test-output", "coverage", "coverage-summary.json");
      const pwPath = join(root, ".test-output", "playwright-results.json");

      expect(readCoverageMetric(covPath)).toEqual({ status: "missing" });
      expect(readPlaywrightStats(pwPath)).toEqual({ status: "missing" });

      writeCoverageJson(root, { total: { lines: { pct: 96.4 } } });
      expect(readCoverageMetric(covPath)).toEqual({
        status: "ok",
        data: { linesPct: 96.4, color: "brightgreen" },
      });

      writeCoverageJson(root, { total: { lines: { pct: 150 } } });
      expect(readCoverageMetric(covPath)).toMatchObject({ status: "invalid" });

      writeCoverageJson(root, "{bad json");
      expect(readCoverageMetric(covPath)).toMatchObject({ status: "invalid" });

      writePlaywrightJson(root, { stats: { expected: 1206, skipped: 2 } });
      expect(readPlaywrightStats(pwPath)).toEqual({
        status: "ok",
        data: { passing: 1206, skipped: 2 },
      });

      writePlaywrightJson(root, { stats: { expected: -1, skipped: 0 } });
      expect(readPlaywrightStats(pwPath)).toMatchObject({ status: "invalid" });
    });
  });

  describe("applyBadgesToContent", () => {
    it("updates existing badges without spanning sibling badges and inserts after License badge", () => {
      const covBadge = "![Coverage](https://img.shields.io/badge/Coverage-95%25-brightgreen.svg)";
      const e2eBadge = "![E2E](https://img.shields.io/badge/E2E-1200%20passing%20%C2%B7%200%20skipped-blue.svg)";

      const existing = [
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)",
        "![Coverage](https://img.shields.io/badge/Coverage-80.5%25-yellowgreen.svg)",
        "![Extra](https://img.shields.io/badge/Other-v1.svg)",
        "![E2E](https://img.shields.io/badge/E2E-100%20passing%20%C2%B7%200%20skipped-blue.svg)",
      ].join(" ");

      const updated = applyBadgesToContent(existing, {
        coverageBadge: covBadge,
        e2eBadge,
      });
      expect(updated.changed).toBe(true);
      expect(updated.content).toContain("![Extra](https://img.shields.io/badge/Other-v1.svg)");
      expect(updated.content).toContain(covBadge);
      expect(updated.content).toContain(e2eBadge);

      const noAnchor = applyBadgesToContent("# Plain Doc", { coverageBadge: covBadge });
      expect(noAnchor.missingCoverageAnchor).toBe(true);
      expect(noAnchor.changed).toBe(false);
    });
  });

  describe("updateBadges", () => {
    it("updates docs, passes only modified files to execFn, and skips commit when unchanged", () => {
      const root = createTempRepo();
      tempDirs.push(root);

      writeFileSync(
        join(root, "README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)\n",
      );
      writeFileSync(
        join(root, "DOCKER_README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)\n",
      );
      writeCoverageJson(root, { total: { lines: { pct: 91.2 } } });
      writePlaywrightJson(root, { stats: { expected: 500, skipped: 0 } });

      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const execSpy = vi.fn();
      const code1 = updateBadges({ rootDir: root, argv: [], env: {}, execFn: execSpy });
      expect(code1).toBe(0);
      expect(execSpy).toHaveBeenCalledOnce();
      expect(execSpy.mock.calls[0]?.[1]).toContain("README.md");
      expect(execSpy.mock.calls[0]?.[1]).toContain("DOCKER_README.md");
      expect(readFileSync(join(root, "README.md"), "utf-8")).toContain("Coverage-91.2%25-green.svg");
      expect(logSpy.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining([
          "Coverage summary: 91.2% (green)",
          "Playwright E2E summary: 500 passing, 0 skipped",
        ]),
      );

      // Second run with identical metrics must not invoke commit even if repo had other changes
      execSpy.mockClear();
      logSpy.mockClear();
      const code2 = updateBadges({ rootDir: root, argv: [], env: {}, execFn: execSpy });
      expect(code2).toBe(0);
      expect(execSpy).not.toHaveBeenCalled();
      expect(logSpy.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining([
          "Coverage summary: 91.2% (green)",
          "Playwright E2E summary: 500 passing, 0 skipped",
        ]),
      );
    });

    it("returns exit code 1 on corrupt JSON, strict missing coverage, or commit failure", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      writeFileSync(join(root, "README.md"), "# No anchor\n");

      expect(updateBadges({ rootDir: root, argv: ["--strict"], env: {} })).toBe(1);

      writeCoverageJson(root, "{corrupt");
      expect(updateBadges({ rootDir: root, argv: ["--no-commit"], env: {} })).toBe(1);

      writeCoverageJson(root, { total: { lines: { pct: 90 } } });
      writeFileSync(
        join(root, "README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)\n",
      );
      const failingExec = vi.fn(() => {
        throw new Error("git failed");
      });
      expect(updateBadges({ rootDir: root, argv: [], env: {}, execFn: failingExec })).toBe(1);
    });
  });
});
