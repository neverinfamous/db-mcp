import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyBadgesToContent,
  countE2eSpecFiles,
  isPartialPlaywrightRun,
  parseCliArgs,
  readCoverageMetric,
  readPlaywrightStats,
  updateBadges,
} from "../../scripts/update-badges.js";
import {
  commitUpdatedBadges,
  resolveCommitRunner,
} from "../../scripts/update-badges-commit.js";

function createTempRepo(): string {
  return mkdtempSync(join(tmpdir(), "db-mcp-update-badges-"));
}

function writeCoverageJson(root: string, payload: unknown, withBom = false): void {
  const dir = join(root, ".test-output", "coverage");
  mkdirSync(dir, { recursive: true });
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  writeFileSync(join(dir, "coverage-summary.json"), withBom ? `\uFEFF${body}` : body);
}

function writePlaywrightJson(root: string, payload: unknown): void {
  const dir = join(root, ".test-output");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "playwright-results.json"),
    typeof payload === "string" ? payload : JSON.stringify(payload),
  );
}

function createSpecFiles(root: string, relPaths: readonly string[]): void {
  for (const rel of relPaths) {
    const full = join(root, "tests", "e2e", rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, "// spec\n");
  }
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
    it("accepts valid flags and rejects blank or unknown args", () => {
      expect(parseCliArgs([])).toEqual({
        ok: true,
        strict: false,
        noCommit: false,
        coverageOnly: false,
        e2eOnly: false,
        allowPartial: false,
      });
      expect(
        parseCliArgs(["--strict", "--no-commit", "--coverage-only", "--e2e-only", "--allow-partial"]),
      ).toEqual({
        ok: true,
        strict: true,
        noCommit: true,
        coverageOnly: true,
        e2eOnly: true,
        allowPartial: true,
      });
      expect(parseCliArgs([""])).toMatchObject({ ok: false });
      expect(parseCliArgs(["--unknown"])).toMatchObject({ ok: false });
      expect(parseCliArgs(["README.md"])).toMatchObject({ ok: false });
    });
  });

  describe("metric readers", () => {
    it("validates coverage/Playwright JSON, strips UTF-8 BOM, and rejects out-of-range or symlinked JSON", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      const covPath = join(root, ".test-output", "coverage", "coverage-summary.json");
      const pwPath = join(root, ".test-output", "playwright-results.json");

      expect(readCoverageMetric(covPath)).toEqual({ status: "missing" });
      expect(readPlaywrightStats(pwPath)).toEqual({ status: "missing" });

      writeCoverageJson(root, { total: { lines: { pct: 96.4 } } }, true);
      expect(readCoverageMetric(covPath)).toEqual({
        status: "ok",
        data: { linesPct: 96.4, color: "brightgreen" },
      });

      writeCoverageJson(root, { total: { lines: { pct: 150 } } });
      expect(readCoverageMetric(covPath)).toMatchObject({ status: "invalid" });

      writeCoverageJson(root, "{bad json");
      expect(readCoverageMetric(covPath)).toMatchObject({ status: "invalid" });

      writePlaywrightJson(root, { suites: [{}], stats: { expected: 1206, skipped: 2 } });
      expect(readPlaywrightStats(pwPath)).toEqual({
        status: "ok",
        data: { passing: 1206, skipped: 2, unexpected: 0, flaky: 0, suites: [{}] },
      });

      writePlaywrightJson(root, { stats: { expected: -1, skipped: 0 } });
      expect(readPlaywrightStats(pwPath)).toMatchObject({ status: "invalid" });

      writePlaywrightJson(root, { stats: { expected: 10, skipped: 0, unexpected: -1 } });
      expect(readPlaywrightStats(pwPath)).toMatchObject({ status: "invalid" });

      const target = join(root, "real.json");
      writeFileSync(target, JSON.stringify({ total: { lines: { pct: 80 } } }));
      const symPath = join(root, "sym.json");
      let symlinkCreated = false;
      try {
        symlinkSync(target, symPath, "file");
        symlinkCreated = true;
      } catch {
        // Symlink creation may require elevated privileges on Windows
      }
      if (symlinkCreated) {
        expect(readCoverageMetric(symPath)).toMatchObject({ status: "invalid" });
      }
    });
  });

  describe("countE2eSpecFiles & isPartialPlaywrightRun", () => {
    it("detects partial Playwright runs and honors project testIgnore, filters, and --allow-partial", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      createSpecFiles(root, ["a.spec.ts", "nested/b.test.ts", "auth.spec.ts", "native.spec.ts", "helpers.ts"]);

      const projects = [
        { testIgnore: ["/auth\\./", "/native\\./"] },
        { testIgnore: ["/auth\\./"] },
      ];
      expect(countE2eSpecFiles(join(root, "tests", "e2e"))).toBe(4);
      expect(countE2eSpecFiles(join(root, "tests", "e2e"), projects)).toBe(3);
      expect(isPartialPlaywrightRun({ suites: [{}] }, root, false)).toBe(true);
      expect(isPartialPlaywrightRun({ suites: [{}, {}, {}], config: { projects } }, root, false)).toBe(false);
      expect(isPartialPlaywrightRun({ suites: [{}, {}], config: { projects } }, root, false)).toBe(true);
      expect(
        isPartialPlaywrightRun(
          { suites: [{}, {}, {}], config: { projects, filteredProjectCount: 1 } },
          root,
          false,
        ),
      ).toBe(true);
      expect(
        isPartialPlaywrightRun(
          { suites: [{}, {}, {}], config: { projects, hasActiveFilter: true } },
          root,
          false,
        ),
      ).toBe(true);
      expect(isPartialPlaywrightRun({ suites: [{}] }, root, true)).toBe(false);
    });
  });

  describe("applyBadgesToContent", () => {
    it("updates badges in a single pass, preserves sibling badges, and inserts after License anchor", () => {
      const covBadge = "![Coverage](https://img.shields.io/badge/Coverage-95%25-brightgreen.svg)";
      const e2eBadge =
        "![E2E](https://img.shields.io/badge/E2E-1200%20passing%20%C2%B7%200%20skipped-blue.svg)";

      const existing = [
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)",
        "![Coverage](https://img.shields.io/badge/Coverage-80.5%25-yellowgreen.svg)",
        "![Extra](https://img.shields.io/badge/Other-v1.svg)",
        "![E2E](https://img.shields.io/badge/E2E-100%20passing%20%C2%B7%200%20skipped-blue.svg)",
      ].join(" ");

      const updated = applyBadgesToContent(existing, { coverageBadge: covBadge, e2eBadge });
      expect(updated.changed).toBe(true);
      expect(updated.content).toContain("![Extra](https://img.shields.io/badge/Other-v1.svg)");
      expect(updated.content).toContain(covBadge);
      expect(updated.content).toContain(e2eBadge);
      expect(applyBadgesToContent(updated.content, { coverageBadge: covBadge, e2eBadge }).changed).toBe(
        false,
      );

      const inserted = applyBadgesToContent(
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)\n",
        { coverageBadge: covBadge, e2eBadge },
      );
      expect(inserted.changed).toBe(true);
      expect(inserted.missingCoverageAnchor).toBe(false);
      expect(inserted.content).toContain(`${covBadge} ${e2eBadge}`);

      const noAnchor = applyBadgesToContent("# Plain Doc", { coverageBadge: covBadge });
      expect(noAnchor.missingCoverageAnchor).toBe(true);
      expect(noAnchor.changed).toBe(false);
    });
  });

  describe("updateBadges & commit helper", () => {
    it("logs summaries, updates docs, skips commit when unchanged, and respects partial/only flags", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      createSpecFiles(root, ["a.spec.ts", "b.spec.ts"]);

      writeFileSync(
        join(root, "README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)\n",
      );
      writeFileSync(
        join(root, "DOCKER_README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)\n",
      );
      writeCoverageJson(root, { total: { lines: { pct: 91.2 } } });
      writePlaywrightJson(root, { suites: [{}], stats: { expected: 20, skipped: 0 } });

      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const execSpy = vi.fn();

      // Partial Playwright run should skip E2E badge unless --allow-partial is passed
      expect(updateBadges({ rootDir: root, argv: [], env: {}, execFn: execSpy })).toBe(0);
      expect(warnSpy).toHaveBeenCalled();
      expect(readFileSync(join(root, "README.md"), "utf-8")).toContain("Coverage-91.2%25-green.svg");
      expect(readFileSync(join(root, "README.md"), "utf-8")).not.toContain("E2E-20");
      expect(execSpy).toHaveBeenCalledOnce();

      // --e2e-only + --allow-partial updates only E2E badge and logs summary
      execSpy.mockClear();
      logSpy.mockClear();
      expect(
        updateBadges({
          rootDir: root,
          argv: ["--e2e-only", "--allow-partial"],
          env: {},
          execFn: execSpy,
        }),
      ).toBe(0);
      expect(readFileSync(join(root, "README.md"), "utf-8")).toContain("E2E-20%20passing");
      expect(logSpy.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining(["Playwright E2E summary: 20 passing, 0 skipped"]),
      );

      // Subsequent run with identical metrics must not call commit
      execSpy.mockClear();
      logSpy.mockClear();
      expect(updateBadges({ rootDir: root, argv: ["--allow-partial"], env: {}, execFn: execSpy })).toBe(0);
      expect(execSpy).not.toHaveBeenCalled();
      expect(logSpy.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining([
          "Coverage summary: 91.2% (green)",
          "Playwright E2E summary: 20 passing, 0 skipped",
        ]),
      );
    });

    it("resolves commit runner and fails closed on commit error or corrupt JSON", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      writeFileSync(join(root, "README.md"), "# No anchor\n");

      expect(updateBadges({ rootDir: root, argv: ["--strict"], env: {} })).toBe(1);

      writeCoverageJson(root, "{corrupt");
      expect(updateBadges({ rootDir: root, argv: ["--no-commit"], env: {} })).toBe(1);

      const agentsCommit = join(root, ".agents", "scripts", "commit.ts");
      mkdirSync(join(root, ".agents", "scripts"), { recursive: true });
      writeFileSync(agentsCommit, "// stub\n");
      expect(resolveCommitRunner(root)).toEqual({ kind: "bun", script: agentsCommit });

      const failingExec = vi.fn(() => {
        throw new Error("git failed");
      });
      expect(commitUpdatedBadges(root, ["README.md"], failingExec)).toBe(false);

      const failRoot = createTempRepo();
      tempDirs.push(failRoot);
      createSpecFiles(failRoot, ["a.spec.ts"]);
      writeFileSync(
        join(failRoot, "README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)\n",
      );
      writeFileSync(
        join(failRoot, "DOCKER_README.md"),
        "[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)\n",
      );
      writePlaywrightJson(failRoot, {
        suites: [{}],
        stats: { expected: 19, skipped: 0, unexpected: 1, flaky: 0 },
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(
        updateBadges({ rootDir: failRoot, argv: ["--e2e-only", "--allow-partial"], env: {} }),
      ).toBe(1);
    });
  });
});
