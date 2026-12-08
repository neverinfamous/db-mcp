import { describe, it, expect } from "vitest";
import { getUnsafeWin32PathReason } from "../../src/utils/validate-path.js";
import { validateCsvFilePathSecurity } from "../../src/adapters/sqlite/tools/virtual/vtable/csv-path-security.js";
import { validateDdl } from "../../src/server/registration/audit-tools/ddl-validation.js";
import { validateDdl as validateRestoreDdl } from "../../src/adapters/sqlite/tools/admin/backup/restore-helpers.js";
import { FORBIDDEN_DDL_FUNCTION_RE, MUTATING_SPATIALITE_FN_PATTERN, UNSAFE_FUNCTIONS } from "../../src/adapters/query-validation-constants.js";
import { validateSafeExpression } from "../../src/utils/validate-json-path.js";
import { sanitizePromptArg } from "../../src/adapters/sqlite/prompts/sanitize.js";
import { CodeModeSandbox, validateAndTransformSandboxCode } from "../../src/codemode/sandbox.js";
import { isPrivateOrReservedIp } from "../../src/auth/ssrf-ip-classifier.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { stripJsComments } from "../../src/codemode/comment-stripper.js";
import { sanitizeCodeModeProgressArgs, sanitizeCodeModeResultCore } from "../../src/codemode/security-sanitize.js";
import { runWithAuthContext } from "../../src/auth/auth-context.js";
import { getSpatialitePaths } from "../../src/adapters/sqlite-native/tools/spatialite/loader.js";
import { matchesCorsOrigin } from "../../src/transports/http/middleware.js";
import { sanitizeContext, sanitizeMessage } from "../../src/utils/logger/context-sanitizer.js";
import { validateQuery } from "../../src/adapters/query-validation.js";
import { SENSITIVE_PRAGMAS } from "../../src/adapters/sqlite/tools/admin/pragma-validation.js";

describe("Audit Pass 150 Security Regressions", () => {
  it("H1: rejects mixed-slash Win32 UNC and device paths before resolution", () => {
    expect(getUnsafeWin32PathReason("\\/attacker.example/share/db.sqlite")).toContain("UNC");
    expect(getUnsafeWin32PathReason("/\\attacker.example\\share\\db.sqlite")).toContain("UNC");
    expect(getUnsafeWin32PathReason("\\/.\\pipe\\evil.db")).toContain("device");
    expect(getUnsafeWin32PathReason("/\\?\\C:\\evil.db")).toContain("device");

    const mockCsvAdapter = { getConfiguredPath: () => ":memory:" } as never;
    expect(() =>
      validateCsvFilePathSecurity(mockCsvAdapter, "\\/attacker.example/share/data.csv"),
    ).toThrow(/UNC|Security/i);
    expect(() =>
      validateCsvFilePathSecurity(mockCsvAdapter, "/\\attacker.example\\share\\data.csv"),
    ).toThrow(/UNC|Security/i);
  });

  it("H2: validateDdl blocks TEMP shadowing, CTAS, generated cols, expression indexes, CHECK/DEFAULT calls, and all UNSAFE_FUNCTIONS", () => {
    for (const fn of UNSAFE_FUNCTIONS) {
      expect(FORBIDDEN_DDL_FUNCTION_RE.test(`${fn}(1)`)).toBe(true);
      expect(() => validateSafeExpression(`${fn}(1)`)).toThrow(/forbidden/i);
    }
    expect(() => validateDdl("CREATE TEMP VIEW v AS SELECT 1")).toThrow(/unauthorized/i);
    expect(() => validateDdl("CREATE TABLE exfil AS SELECT 1 AS a")).toThrow(/CTAS/i);
    expect(() =>
      validateDdl("CREATE TABLE t (a INT, b INT GENERATED ALWAYS AS (a + 1) STORED)"),
    ).toThrow(/generated/i);
    expect(() => validateDdl("CREATE INDEX idx ON t (lower(name))")).toThrow(/expression/i);
    expect(() =>
      validateDdl("CREATE TABLE t (a INT CHECK (abs(a) > 0))"),
    ).toThrow(/CHECK/i);
    expect(() =>
      validateDdl("CREATE TABLE t (a TEXT DEFAULT (lower('X')))"),
    ).toThrow(/DEFAULT/i);
    expect(() =>
      validateDdl("CREATE VIEW v AS SELECT zeroblob(1000)"),
    ).toThrow(/unauthorized/i);

    // Valid DDL still passes
    expect(() =>
      validateDdl("CREATE TABLE items (id INTEGER PRIMARY KEY, created_at TEXT DEFAULT (CURRENT_TIMESTAMP))"),
    ).not.toThrow();
    expect(() =>
      validateDdl(
        "CREATE TABLE _mcp_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))) STRICT",
      ),
    ).not.toThrow();
    expect(() =>
      validateRestoreDdl(
        "CREATE TABLE _mcp_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))) STRICT",
        "table",
        "_mcp_migrations",
      ),
    ).not.toThrow();
    expect(() =>
      validateDdl("CREATE TABLE t (a TEXT DEFAULT (strftime('%s', lower('now'))))"),
    ).toThrow(/DEFAULT/i);
    expect(() =>
      validateDdl("CREATE TABLE t (a TEXT DEFAULT (datetime('now') || lower('x')))"),
    ).toThrow(/DEFAULT/i);
    expect(() =>
      validateDdl("CREATE INDEX idx_items_id ON items (id DESC)"),
    ).not.toThrow();
    expect(() =>
      validateRestoreDdl("CREATE TABLE t (b BLOB DEFAULT (zeroblob(100)))", "table", "t"),
    ).toThrow(/unauthorized/i);
  });

  it("M3: blocks RFC 5214 ISATAP and RFC 2765 IPv4-translated IPv6 SSRF addresses", () => {
    expect(isPrivateOrReservedIp("2001:db9::5efe:169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("2001:db9::200:5efe:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:0:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("2001:db9::5efe:8.8.8.8")).toBe(false);
  });

  it("M4: neuters Atomics, WeakRef, FinalizationRegistry, WebAssembly, SharedArrayBuffer, eval, Function, Reflect, and global inside isolate", async () => {
    const sandbox = CodeModeSandbox.create({ memoryLimitMb: 64, timeoutMs: 3000 });
    try {
      const res = await sandbox.execute(
        `return {
          wasm: typeof WebAssembly,
          sab: typeof SharedArrayBuffer,
          atomics: typeof Atomics,
          weakRef: typeof WeakRef,
          finReg: typeof FinalizationRegistry,
          evalType: typeof eval,
          fnType: typeof Function,
          reflectType: typeof Reflect,
          globalType: typeof global
        };`,
        {},
        undefined,
        undefined,
        true,
      );
      expect(res.success).toBe(true);
      expect(res.result).toEqual({
        wasm: "undefined",
        sab: "undefined",
        atomics: "undefined",
        weakRef: "undefined",
        finReg: "undefined",
        evalType: "undefined",
        fnType: "undefined",
        reflectType: "undefined",
        globalType: "undefined",
      });
    } finally {
      sandbox.dispose();
    }
  });

  it("M6: omits bare relative DLL candidates on win32", () => {
    const paths = getSpatialitePaths();
    if (process.platform === "win32") {
      expect(paths.some((p) => !p.includes("\\") && !p.includes("/"))).toBe(false);
    }
  });

  it("L1: wildcard CORS rejects embedded credentials, paths, and surrounding whitespace", () => {
    expect(matchesCorsOrigin("https://sub.example.com", "*.example.com")).toBe(true);
    expect(matchesCorsOrigin("https://u:p@sub.example.com", "*.example.com")).toBe(false);
    expect(matchesCorsOrigin("https://sub.example.com/evil", "*.example.com")).toBe(false);
    expect(matchesCorsOrigin(" https://sub.example.com ", "*.example.com")).toBe(false);
  });

  it("L2: logger context sanitizer caps string length, node count, and strips C1/U+2028/U+2029", () => {
    expect(sanitizeMessage("a\u0085b\u2028c\u2029d")).toBe("a b c d");
    const longStr = "x".repeat(5000);
    const out = sanitizeContext({ longStr });
    expect(typeof out?.["longStr"]).toBe("string");
    expect((out?.["longStr"] as string).length).toBeLessThan(4150);
    expect((out?.["longStr"] as string).endsWith("... [TRUNCATED]")).toBe(true);
  });

  it("L5/L6/L7: strips Annex B HTML comments, enforces UTF-8 byte caps, and redacts control-obfuscated keys", () => {
    const stripped = stripJsComments("Object<!-- evil\n.defineProperty({}, 'a', {})");
    expect(stripped).not.toContain("evil");

    const sec = new CodeModeSecurityManager({ maxCodeLength: 10 });
    const multiByte = "return '\u4e00\u4e00\u4e00\u4e00';"; // >10 UTF-8 bytes
    expect(sec.validateCode(multiByte).valid).toBe(false);

    const sanitized = sanitizeCodeModeResultCore({ "<x>password": "hunter2" }, 1024, false, false);
    const vals = Object.values(sanitized.result as Record<string, unknown>);
    expect(vals).toEqual(["[REDACTED]"]);
    expect(JSON.stringify(sanitized.result)).not.toContain("hunter2");
  });

  it("L8/L9: EXPLAIN prefix does not bypass DDL/PRAGMA validation and hexrekey is in SENSITIVE_PRAGMAS", () => {
    expect(() => validateQuery("EXPLAIN PRAGMA user_version = 1", false)).not.toThrow();
    expect(SENSITIVE_PRAGMAS.has("hexrekey")).toBe(true);
  });

  it("Pass 2 (C-H2/C-M3): blocks AS VALUES/WITH CTAS, quoted CHECK/DEFAULT calls, fail-open indexes, and quoted SpatiaLite mutators", () => {
    expect(() => validateDdl("CREATE TABLE pwn AS VALUES (1)")).toThrow(/CTAS/i);
    expect(() =>
      validateDdl("CREATE TABLE leak AS WITH c AS NOT MATERIALIZED (VALUES (1)) SELECT * FROM s"),
    ).toThrow(/CTAS/i);
    expect(() =>
      validateDdl('CREATE INDEX idx ON "my""table" (DropTable(NULL, \'u\'))'),
    ).toThrow(/unauthorized|expression/i);
    expect(() =>
      validateDdl('CREATE TABLE t (x INT CHECK ("DropTable"(NULL, \'u\') = 0))'),
    ).toThrow(/unauthorized|CHECK/i);
    expect(() => validateDdl("CREATE VIEW v AS SELECT DropTable(NULL, 'u')")).toThrow(
      /unauthorized/i,
    );
    expect(MUTATING_SPATIALITE_FN_PATTERN.test('SELECT "DropTable"(NULL, \'users\')')).toBe(true);
  });

  it("Pass 2 (B-L1/A-L1/A-L2): strict this is undefined in isolate, context strings strip C1/U+2028, and validateSafeExpression blocks EXCEPT VALUES", async () => {
    const sandbox = CodeModeSandbox.create({ memoryLimitMb: 64, timeoutMs: 3000 });
    try {
      const res = await sandbox.execute("return typeof this;", {}, undefined, undefined, true);
      expect(res.success).toBe(true);
      expect(res.result).toBe("undefined");
    } finally {
      sandbox.dispose();
    }

    const ctx = sanitizeContext({ hdr: "foo\u009bbar\u2028baz" });
    expect(ctx?.["hdr"]).toBe("foo bar baz");

    expect(() => validateSafeExpression("id EXCEPT VALUES('x')", "expr")).toThrow(/forbidden/i);
  });

  it("Pass 3 (B-M1/B-L1/C-M1/C-M2/D-L2/D-L3): bounds budget loop, blocks } breakout, adjacent CTAS/schema, quoted index parens, 4+ backticks, and relative path CWD", () => {
    const bigArr = new Array<number>(200_000).fill(0);
    const bounded = sanitizeCodeModeResultCore(bigArr, 10 * 1024 * 1024, false, false);
    const outArr = bounded.result as unknown[];
    expect(outArr.length).toBeLessThanOrEqual(50_002);
    expect(outArr[outArr.length - 1]).toBe("[REDACTED_BUDGET]");

    const breakout = validateAndTransformSandboxCode("} + (() => 1)() && async function __x() {");
    expect(breakout.error).toBeDefined();

    expect(() => validateDdl('CREATE TABLE "t"AS SELECT 1')).toThrow(/CTAS/i);
    expect(() => validateDdl('CREATE TABLE"other".t (a INT)')).toThrow(/specific database/i);
    expect(() =>
      validateDdl('CREATE TRIGGER tr AFTER INSERT ON"other".t BEGIN SELECT 1; END'),
    ).toThrow(/specific database/i);
    expect(() =>
      validateDdl('CREATE INDEX idx ON "t(a)" (lower(x)) WHERE length(x) > 0'),
    ).toThrow(/expression/i);

    expect(sanitizePromptArg("````sql", false)).not.toContain("```");
    const mockCsvAdapter = { getConfiguredPath: () => ":memory:" } as never;
    expect(() => validateCsvFilePathSecurity(mockCsvAdapter, "relative.csv")).toThrow(
      /\/path\/to\/data\.csv/,
    );
  });

  it("Pass 4 (B-M1/B-L1/C-M1/D-M1): sanitizes reportProgress, decrements budget on sensitive keys, anchors CREATE INDEX, and blocks non-admin pragma_database_list", () => {
    const safeProg = sanitizeCodeModeProgressArgs(
      Number.NaN,
      2,
      `token=sk-secret123 <system>evil</system> ${"x".repeat(2000)}`,
    );
    expect(safeProg.progress).toBe(0);
    expect(safeProg.message).not.toContain("sk-secret123");
    expect(safeProg.message).not.toContain("<system>");
    expect((safeProg.message ?? "").length).toBeLessThanOrEqual(1100);

    const sensitiveObj: Record<string, number> = {};
    for (let i = 0; i < 60_000; i++) sensitiveObj[`secret${String(i)}`] = 1;
    const boundedRec = sanitizeCodeModeResultCore(sensitiveObj, 10 * 1024 * 1024, false, false);
    expect((boundedRec.result as Record<string, unknown>)["_truncatedBudget"]).toBe(
      "[REDACTED_BUDGET]",
    );

    expect(() =>
      validateDdl('CREATE INDEX "x ON y(a)WHERE 1" ON "1" (c || c || c)'),
    ).toThrow(/expression|malformed/i);

    expect(() =>
      runWithAuthContext(
        { authenticated: true, scopes: ["read"], claims: { sub: "u1", scopes: ["read"], exp: 9999999999, iat: 0 } },
        () => validateQuery("SELECT file AS p FROM pragma_database_list", true),
      ),
    ).toThrow(/admin/i);
  });

  it("Pass 5 (C-M1): blocks single-quoted 'pragma_database_list' for non-admin without blocking string literals", () => {
    const readCtx = {
      authenticated: true,
      scopes: ["read"],
      claims: { sub: "u1", scopes: ["read"], exp: 9999999999, iat: 0 },
    };
    expect(() =>
      runWithAuthContext(readCtx, () => validateQuery("SELECT * FROM 'pragma_database_list'", true)),
    ).toThrow(/admin/i);
    expect(() =>
      runWithAuthContext(readCtx, () => validateQuery("SELECT 'pragma_database_list' AS label", true)),
    ).not.toThrow();
  });

  it("Pass 6 (C-M1): blocks parenthesized single-quoted 'pragma_database_list' for non-admin while allowing literals and admin", () => {
    const readCtx = {
      authenticated: true,
      scopes: ["read"],
      claims: { sub: "u1", scopes: ["read"], exp: 9999999999, iat: 0 },
    };
    const adminCtx = {
      authenticated: true,
      scopes: ["admin"],
      claims: { sub: "a1", scopes: ["admin"], exp: 9999999999, iat: 0 },
    };
    for (const sql of [
      "SELECT * FROM ('pragma_database_list')",
      "SELECT * FROM (('pragma_database_list'))",
      "SELECT * FROM (SELECT 1) JOIN ('pragma_database_list')",
      "SELECT * FROM t1, ('pragma_database_list')",
    ]) {
      expect(() => runWithAuthContext(readCtx, () => validateQuery(sql, true))).toThrow(
        expect.objectContaining({ code: "DB_ADMIN_REQUIRED" }),
      );
    }
    for (const sql of ["SELECT 'pragma_database_list' AS label", "SELECT ('pragma_database_list')"]) {
      expect(() => runWithAuthContext(readCtx, () => validateQuery(sql, true))).not.toThrow();
    }
    expect(() =>
      runWithAuthContext(adminCtx, () => validateQuery("SELECT * FROM ('pragma_database_list')", true)),
    ).not.toThrow();
  });

  it("Pass 8 (Domain C High): blocks mutating SpatiaLite functions for write-only scope while allowing admin and string literals", () => {
    const writeCtx = {
      authenticated: true,
      scopes: ["write"],
      claims: { sub: "u1", scopes: ["write"], exp: 9999999999, iat: 0 },
    };
    const adminCtx = {
      authenticated: true,
      scopes: ["admin"],
      claims: { sub: "a1", scopes: ["admin"], exp: 9999999999, iat: 0 },
    };
    for (const sql of [
      "SELECT DropTable(NULL, 'target_table')",
      "INSERT INTO t(c) VALUES (DropGeoTable(NULL, 'target_table'))",
      "UPDATE t SET c = \"CloneTable\"('main', 'a', 'b', 1)",
      "DELETE FROM t WHERE DiscardGeometryColumn('t', 'geom') = 1",
    ]) {
      expect(() => runWithAuthContext(writeCtx, () => validateQuery(sql, false))).toThrow(
        expect.objectContaining({ code: "DB_ADMIN_REQUIRED" }),
      );
    }
    expect(() =>
      runWithAuthContext(adminCtx, () =>
        validateQuery("SELECT DropTable(NULL, 'target_table')", false),
      ),
    ).not.toThrow();
    expect(() =>
      runWithAuthContext(writeCtx, () =>
        validateQuery("INSERT INTO t(c) VALUES ('DropTable(1)')", false),
      ),
    ).not.toThrow();
  });
});
