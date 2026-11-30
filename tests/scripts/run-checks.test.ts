import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkFileLengths,
  countBufferLines,
  loadHealthStatus,
  parseCliArgs,
} from "../../scripts/run-checks.js";

function createTempRepo(): string {
  return mkdtempSync(join(tmpdir(), "db-mcp-run-checks-"));
}

describe("scripts/run-checks.ts", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("parseCliArgs", () => {
    it("accepts omitted target, lint, typecheck, and --no-cache", () => {
      expect(parseCliArgs([])).toEqual({ ok: true, target: undefined, noCache: false });
      expect(parseCliArgs(["lint"])).toEqual({ ok: true, target: "lint", noCache: false });
      expect(parseCliArgs(["typecheck"])).toEqual({ ok: true, target: "typecheck", noCache: false });
      expect(parseCliArgs(["lint", "--no-cache"])).toEqual({ ok: true, target: "lint", noCache: true });
      expect(parseCliArgs(["--no-cache"])).toEqual({ ok: true, target: undefined, noCache: true });
    });

    it("rejects blank arguments, unknown targets, unknown flags, duplicates, and --no-cache with typecheck", () => {
      expect(parseCliArgs([""])).toMatchObject({ ok: false });
      expect(parseCliArgs(["   "])).toMatchObject({ ok: false });
      expect(parseCliArgs(["typechek"])).toMatchObject({ ok: false });
      expect(parseCliArgs(["--help"])).toMatchObject({ ok: false });
      expect(parseCliArgs(["lint", "typecheck"])).toMatchObject({ ok: false });
      expect(parseCliArgs(["typecheck", "--no-cache"])).toMatchObject({ ok: false });
    });
  });

  describe("checkFileLengths", () => {
    it("scans files starting with dist/vendor in src while skipping skipped directories and test/bench/d.ts files", () => {
      const root = createTempRepo();
      tempDirs.push(root);

      mkdirSync(join(root, "src", "stats"), { recursive: true });
      mkdirSync(join(root, "src", "dist"), { recursive: true });
      mkdirSync(join(root, "src", "vendor"), { recursive: true });
      mkdirSync(join(root, "scripts"), { recursive: true });
      mkdirSync(join(root, "tests", "e2e"), { recursive: true });
      mkdirSync(join(root, "skills", "sqlite"), { recursive: true });
      mkdirSync(join(root, "skills", "datadog"), { recursive: true });

      writeFileSync(join(root, "src", "stats", "distribution.ts"), "export const a = 1;\n");
      writeFileSync(join(root, "src", "stats", "distance.ts"), "export const b = 2;\n");
      writeFileSync(join(root, "src", "stats", "vendor-helper.ts"), "export const c = 3;\n");
      writeFileSync(join(root, "skills", "sqlite", "SKILL.md"), "# sqlite\n");

      // Should be skipped
      writeFileSync(join(root, "src", "dist", "bundle.ts"), "export const x = 1;\n".repeat(600));
      writeFileSync(join(root, "src", "vendor", "third.ts"), "export const y = 1;\n".repeat(600));
      writeFileSync(join(root, "src", "stats", "foo.test.ts"), "export const t = 1;\n".repeat(600));
      writeFileSync(join(root, "src", "stats", "foo.bench.ts"), "export const bm = 1;\n".repeat(600));
      writeFileSync(join(root, "src", "stats", "foo.d.ts"), "export type T = string;\n".repeat(600));
      writeFileSync(join(root, "skills", "datadog", "SKILL.md"), "# dd\n".repeat(600));

      const okRes = checkFileLengths(root);
      expect(okRes.ok).toBe(true);
      expect(okRes.scanned).toBe(4);
      expect(okRes.violations).toHaveLength(0);

      // Verify dist*-prefixed files are actually checked for > 500 lines
      writeFileSync(join(root, "src", "stats", "distribution.ts"), "export const line = 1;\n".repeat(501));
      const failRes = checkFileLengths(root);
      expect(failRes.ok).toBe(false);
      expect(failRes.violations).toHaveLength(1);
      expect(failRes.violations[0]?.path).toContain("distribution.ts");
    });

    it("emits path boundary warning when src/ file uses path.resolve(...).startsWith(...)", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      mkdirSync(join(root, "src", "utils"), { recursive: true });
      writeFileSync(
        join(root, "src", "utils", "path-check.ts"),
        "export const bad = (p: string, base: string) => path.resolve(p).startsWith(base);\n",
      );

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = checkFileLengths(root);
      expect(res.ok).toBe(true);
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy.mock.calls[0]?.[0]).toContain("Path boundary warning");
    });
  });

  describe("countBufferLines", () => {
    it("matches split(/\\r?\\n/) line counting across LF, CRLF, empty, and non-terminated inputs", () => {
      const cases = ["", "a", "a\n", "a\r\n", "\n", "a\nb", "a\r\nb\r\n", "a\n\n"];
      for (const sample of cases) {
        const segments = sample.split(/\r?\n/);
        const expected = segments.at(-1) === "" ? segments.length - 1 : segments.length;
        expect(countBufferLines(Buffer.from(sample, "utf-8"))).toBe(expected);
      }
    });
  });

  describe("loadHealthStatus", () => {
    it("loads valid booleans, ignores invalid types, and warns on corrupt JSON", () => {
      const root = createTempRepo();
      tempDirs.push(root);
      const statusFile = join(root, "health-status.json");

      writeFileSync(statusFile, JSON.stringify({ lintOk: false, typecheckOk: "bad", codeMapOk: true }));
      expect(loadHealthStatus(statusFile)).toEqual({ lintOk: false, typecheckOk: false, codeMapOk: true });

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      writeFileSync(statusFile, "{not-valid-json");
      expect(loadHealthStatus(statusFile)).toEqual({ lintOk: false, typecheckOk: false, codeMapOk: false });
      expect(warnSpy).toHaveBeenCalledOnce();

      writeFileSync(statusFile, "[]");
      expect(loadHealthStatus(statusFile)).toEqual({ lintOk: false, typecheckOk: false, codeMapOk: false });
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy.mock.calls[1]?.[0]).toContain("Ignoring non-object health status");
    });
  });

  describe("CLI entrypoint", () => {
    it("fails closed with non-zero exit code on unknown target", () => {
      const [exe, args] =
        process.platform === "win32"
          ? [process.env["ComSpec"] ?? "cmd.exe", ["/d", "/c", "pnpm", "exec", "tsx", "scripts/run-checks.ts", "nonexistent-target"]]
          : ["pnpm", ["exec", "tsx", "scripts/run-checks.ts", "nonexistent-target"]];
      const res = spawnSync(exe, args, {
        cwd: process.cwd(),
        encoding: "utf-8",
        windowsHide: true,
      });
      expect(res.status).not.toBe(0);
      expect(res.stdout).not.toContain("Checks passed!");
      expect(res.stderr).not.toContain("DEP0190");
    });
  });
});
