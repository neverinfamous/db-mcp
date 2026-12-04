import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Monitoring Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = {
      timestamp: new Date(),
      requestId: "test-req",
    };
    const codeModeContext = {
      timestamp: new Date(),
      requestId: "test-req-codemode",
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_active_locks", () => {
    it("should return active locks with empty/undefined params and Code Mode aliases", async () => {
      const directRes = (await tools.get("sqlite_active_locks")?.({})) as {
        success: boolean;
        locks?: { database: string; status: string }[];
      };
      expect(directRes.success).toBe(true);
      expect(Array.isArray(directRes.locks)).toBe(true);

      const undefRes = (await tools.get("sqlite_active_locks")?.(undefined)) as {
        success: boolean;
        locks?: { database: string; status: string }[];
      };
      expect(undefRes.success).toBe(true);
      expect(Array.isArray(undefRes.locks)).toBe(true);

      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      for (const call of [
        () => mon["activeLocks"]?.(),
        () => mon["activeLocks"]?.({}),
        () => mon["activeLocks"]?.(null),
        () => mon["activeLocks"]?.(new Map()),
        () => mon["activeLocks"]?.(new Set()),
        () => mon["activeLocks"]?.([]),
        () => mon["activeLocks"]?.([{}]),
        () => mon["locks"]?.(),
        () => mon["locks"]?.({}),
        () => mon["locks"]?.(null),
      ]) {
        const res = (await call()) as {
          success: boolean;
          locks?: { database: string; status: string }[];
        };
        expect(res.success).toBe(true);
        expect(Array.isArray(res.locks)).toBe(true);
      }
    });

    it("should reject unknown keys and positional arguments on sqlite_active_locks", async () => {
      const unknownKeyRes = (await tools.get("sqlite_active_locks")?.({
        database: "main",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(unknownKeyRes.success).toBe(false);
      expect(unknownKeyRes.code).toBe("VALIDATION_ERROR");
      expect(unknownKeyRes.category).toBe("validation");

      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const posRes = (await mon["activeLocks"]?.("main")) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(posRes.success).toBe(false);
      expect(posRes.code).toBe("VALIDATION_ERROR");
      expect(posRes.category).toBe("validation");
    });
  });

  describe("sqlite_wal_size", () => {
    it("should return WAL size for main and temp with literal Direct MCP inputs and Code Mode aliases/containers", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      for (const variant of [
        {},
        undefined,
        { database: "main" },
        { database: "  main  " },
        { database: '"main"' },
        { database: "'main'" },
        { database: "[main]" },
        { database: "`main`" },
        { database: "MAIN" },
        { database: '"temp"' },
        { database: "TEMP" },
      ]) {
        const res = (await tools.get("sqlite_wal_size")?.(variant)) as {
          success: boolean;
          walSizeBytes?: number;
        };
        expect(res.success).toBe(true);
        expect(typeof res.walSizeBytes).toBe("number");
        expect(res.walSizeBytes).toBeGreaterThanOrEqual(0);
      }

      for (const variant of [
        null, new Map([["database", "main"]]), ["main"], new Set(["main"]),
        [], new Set(), [{ schema: "main" }], new Set([{ database: "main" }]),
        { database: new Map([["database", "main"]]) }, { database: [] }, { database: [null, "main"] },
        { database: null }, { database: null, schema: "main" },
        { database: "main", schema: null }, { database: "main", schema: "", alias: "   " },
        { database: "", schema: "main" }, { database: '""', schema: "main" },
        { schema: "main" }, { alias: "main" }, { db: "main" }, { name: "main" },
        { schema: "TEMP" },
      ]) {
        const res = (await codeModeTools.get("sqlite_wal_size")?.(
          variant,
        )) as {
          success: boolean;
          walSizeBytes?: number;
        };
        expect(res.success).toBe(true);
        expect(typeof res.walSizeBytes).toBe("number");
        expect(res.walSizeBytes).toBeGreaterThanOrEqual(0);
      }

      for (const call of [
        () => mon["walSize"]?.(),
        () => mon["walSize"]?.(null),
        () => mon["walSize"]?.("main"),
        () => mon["walSize"]?.('"temp"'),
        () => mon["walSize"]?.({ schema: "main" }),
        () => mon["walSize"]?.(new Map([["database", "main"]])),
        () => mon["walSize"]?.(new Set(["main"])),
        () => mon["walSize"]?.(["main"]),
        () => mon["walSize"]?.([{ database: "main" }]),
        () => mon["walSize"]?.([]),
        () => mon["walSize"]?.(new Set()),
        () => mon["walSize"]?.([null, "main"]),
        () => mon["walSize"]?.(undefined, undefined, "main"),
        () => mon["walSize"]?.(new Map(), "main"),
        () => mon["walSize"]?.("", new Map([["schema", "main"]])),
        () => mon["walSize"]?.("", { database: "main" }),
        () => mon["walSize"]?.('""', { schema: "main" }),
      ]) {
        const res = (await call()) as {
          success: boolean;
          walSizeBytes?: number;
        };
        expect(res.success).toBe(true);
        expect(typeof res.walSizeBytes).toBe("number");
      }
    });

    it("should reject empty, quoted-empty, null-byte, dot-containing, and unbalanced-quote identifiers on sqlite_wal_size", async () => {
      for (const invalid of ["", "   "]) {
        const res = (await tools.get("sqlite_wal_size")?.({
          database: invalid,
        })) as {
          success: boolean;
          code?: string;
          category?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.category).toBe("validation");
      }

      for (const invalid of [
        '""', "''", "[]", "``", '"   "', "main\x00", "main.", ".main",
        "main.sub", '"main', 'main"', "[main", "main; DROP TABLE test_users",
      ]) {
        const res = (await tools.get("sqlite_wal_size")?.({
          database: invalid,
        })) as {
          success: boolean;
          code?: string;
          category?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }

      const notFound = (await tools.get("sqlite_wal_size")?.({
        database: '"nonexistent_wal_db"',
      })) as {
        success: boolean;
        code?: string;
        category?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(notFound.success).toBe(false);
      expect(notFound.code).toBe("DATABASE_NOT_FOUND");
      expect(notFound.category).toBe("resource");
      expect(notFound.details?.resourceType).toBe("database");
      expect(notFound.details?.resourceName).toBe("nonexistent_wal_db");

      const directAliasRejected = (await tools.get("sqlite_wal_size")?.({
        schema: "main",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(directAliasRejected.success).toBe(false);
      expect(directAliasRejected.code).toBe("VALIDATION_ERROR");
      expect(directAliasRejected.category).toBe("validation");

      const wrongAliasType = (await codeModeTools.get("sqlite_wal_size")?.({
        schema: 123,
      })) as {
        success: boolean;
        error?: string;
        code?: string;
      };
      expect(wrongAliasType.success).toBe(false);
      expect(wrongAliasType.code).toBe("VALIDATION_ERROR");
      expect(wrongAliasType.error).not.toContain("schema:");
    });
  });

  describe("sqlite_memory_usage", () => {
    it("should return memory usage for main and temp with literal Direct MCP inputs and Code Mode aliases/containers", async () => {
      const mainRes = (await tools.get("sqlite_memory_usage")?.({})) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        cacheSizeBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(mainRes.success).toBe(true);
      expect(typeof mainRes.estimatedMemoryBytes).toBe("number");
      expect(typeof mainRes.cacheSizeBytes).toBe("number");
      expect(typeof mainRes.pageCount).toBe("number");
      expect(typeof mainRes.pageSize).toBe("number");

      for (const variant of [
        {},
        undefined,
        { database: "main" },
        { database: "  main  " },
        { database: '"main"' },
        { database: "'main'" },
        { database: "[main]" },
        { database: "`main`" },
        { database: "MAIN" },
        { database: '"temp"' },
        { database: "TEMP" },
      ]) {
        const res = (await tools.get("sqlite_memory_usage")?.(variant)) as {
          success: boolean;
          pageSize?: number;
        };
        expect(res.success).toBe(true);
        expect(res.pageSize).toBeGreaterThan(0);
      }

      for (const variant of [
        null, new Map([["database", "main"]]), ["main"], new Set(["main"]),
        [], new Set(), [{ schema: "main" }], new Set([{ database: "main" }]),
        { schema: "main" }, { alias: "main" }, { db: "main" }, { name: "main" },
        { target: "main" }, { databaseName: "main" }, { database_name: "main" },
        { dbName: "main" }, { db_name: "main" }, { schemaName: "main" },
        { schema_name: "main" }, { database: ["main"] }, { database: ["", "temp"] },
        { schema: new Set(["temp"]) }, { database: new Set(["", "temp"]) },
        { database: { schema: "temp" } }, { database: new Map([["db", "temp"]]), alias: null },
        { database: [{ schema: "temp" }], alias: null },
        { schema: "TEMP" },
      ]) {
        const res = (await codeModeTools.get("sqlite_memory_usage")?.(
          variant,
        )) as {
          success: boolean;
          pageSize?: number;
        };
        expect(res.success).toBe(true);
        expect(res.pageSize).toBeGreaterThan(0);
      }

      const directAliasRejected = (await tools.get("sqlite_memory_usage")?.({
        schema: "main",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(directAliasRejected.success).toBe(false);
      expect(directAliasRejected.code).toBe("VALIDATION_ERROR");
      expect(directAliasRejected.category).toBe("validation");

      const wrongAliasType = (await codeModeTools.get("sqlite_memory_usage")?.({
        schema: 123,
      })) as {
        success: boolean;
        error?: string;
        code?: string;
      };
      expect(wrongAliasType.success).toBe(false);
      expect(wrongAliasType.code).toBe("VALIDATION_ERROR");
      expect(wrongAliasType.error).not.toContain("schema:");
    });

    it("should reject empty, quoted-empty, null-byte, and dot-bounded identifiers with validation errors", async () => {
      for (const invalid of ["", "   "]) {
        const res = (await tools.get("sqlite_memory_usage")?.({
          database: invalid,
        })) as {
          success: boolean;
          code?: string;
          category?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.category).toBe("validation");
      }

      for (const invalid of [
        '""', "''", "[]", "``", "main\x00", "main.", ".main",
        '"main."', '".main"', '"."', '"main.sub"', '"main sub"', '""main""',
      ]) {
        const res = (await tools.get("sqlite_memory_usage")?.({
          database: invalid,
        })) as {
          success: boolean;
          code?: string;
          category?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }
    });

    it("should return DATABASE_NOT_FOUND with resourceName for unattached databases", async () => {
      const res = (await tools.get("sqlite_memory_usage")?.({
        database: '"nonexistent_db"',
      })) as {
        success: boolean;
        code?: string;
        category?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.category).toBe("resource");
      expect(res.details?.resourceType).toBe("database");
      expect(res.details?.resourceName).toBe("nonexistent_db");
    });
  });

  describe("sqlite_database_stats", () => {
    it("should return database stats for main and temp with literal Direct MCP inputs and Code Mode aliases/containers", async () => {
      for (const variant of [
        {},
        undefined,
        { database: "main" },
        { database: "  main  " },
        { database: '"main"' },
        { database: "'main'" },
        { database: "[main]" },
        { database: "`main`" },
        { database: '"temp"' },
        { database: "TEMP" },
      ]) {
        const res = (await tools.get("sqlite_database_stats")?.(variant)) as {
          success: boolean;
          stats?: { version: string; dbSizeBytes: number; journalMode: string; compileOptions: string[] };
        };
        expect(res.success).toBe(true);
        expect(typeof res.stats?.version).toBe("string");
        expect(typeof res.stats?.dbSizeBytes).toBe("number");
        expect(typeof res.stats?.journalMode).toBe("string");
        expect(Array.isArray(res.stats?.compileOptions)).toBe(true);
      }

      for (const variant of [
        null, new Map([["database", "main"]]), ["main"], new Set(["main"]),
        [], new Set(), [{ schema: "main" }], new Set([{ database: "main" }]),
        { schema: "main" }, { alias: "main" }, { db: "main" }, { name: "main" },
        { target: "main" }, { databaseName: "main" }, { database_name: "main" },
        { dbName: "main" }, { db_name: "main" }, { schemaName: "main" },
        { schema_name: "main" }, { schema: "TEMP" },
      ]) {
        const res = (await codeModeTools.get("sqlite_database_stats")?.(
          variant,
        )) as {
          success: boolean;
          stats?: { version: string; dbSizeBytes: number; journalMode: string; compileOptions: string[] };
        };
        expect(res.success).toBe(true);
        expect(typeof res.stats?.version).toBe("string");
      }

      const directAliasRejected = (await tools.get("sqlite_database_stats")?.({
        schema: "main",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(directAliasRejected.success).toBe(false);
      expect(directAliasRejected.code).toBe("VALIDATION_ERROR");
      expect(directAliasRejected.category).toBe("validation");

      const wrongAliasType = (await codeModeTools.get("sqlite_database_stats")?.({
        schema: 123,
      })) as {
        success: boolean;
        error?: string;
        code?: string;
      };
      expect(wrongAliasType.success).toBe(false);
      expect(wrongAliasType.code).toBe("VALIDATION_ERROR");
      expect(wrongAliasType.error).not.toContain("schema:");
    });

    it("should reject invalid identifiers and return DATABASE_NOT_FOUND for unattached databases", async () => {
      const emptyQuoted = (await tools.get("sqlite_database_stats")?.({
        database: '""',
      })) as {
        success: boolean;
        code?: string;
      };
      expect(emptyQuoted.success).toBe(false);
      expect(emptyQuoted.code).toBe("INVALID_IDENTIFIER");

      const notFound = (await tools.get("sqlite_database_stats")?.({
        database: "missing_db",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(notFound.success).toBe(false);
      expect(notFound.code).toBe("DATABASE_NOT_FOUND");
      expect(notFound.details?.resourceName).toBe("missing_db");

      const codeModeAliasNotFound = (await codeModeTools.get(
        "sqlite_database_stats",
      )?.({
        schema: "missing_db",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(codeModeAliasNotFound.success).toBe(false);
      expect(codeModeAliasNotFound.code).toBe("DATABASE_NOT_FOUND");
      expect(codeModeAliasNotFound.details?.resourceName).toBe("missing_db");
    });

    it("should support Code Mode positional arguments and method aliases", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      for (const call of [
        () => mon["memUsage"]?.("temp"),
        () => mon["memoryUsage"]?.(["temp"]),
        () => mon["memoryUsage"]?.(["", "temp"]),
        () => mon["memoryUsage"]?.(['""', "temp"]),
        () => mon["memoryUsage"]?.([{}, "temp"]),
        () => mon["memoryUsage"]?.([{ database: "" }, { schema: "temp" }]),
        () => mon["memoryUsage"]?.(new Set(["temp"])),
        () => mon["memoryUsage"]?.(new Set(["", "temp"])),
        () => mon["memoryUsage"]?.({ databaseName: "", database_name: "temp" }),
        () => mon["memoryUsage"]?.({ database_name: "temp", databaseName: "" }),
        () => mon["memoryUsage"]?.({ dbName: '""', db_name: "temp" }),
        () => mon["memoryUsage"]?.({ schema: "temp" }, { schema: null }),
        () => mon["memoryUsage"]?.({ schema: "temp" }, { schema: "" }),
        () => mon["memoryUsage"]?.(null, "temp"),
        () => mon["memoryUsage"]?.(undefined, "temp"),
        () => mon["memoryUsage"]?.("", "temp"),
        () => mon["memoryUsage"]?.('""', "temp"),
        () => mon["memoryUsage"]?.({}, "temp"),
      ]) {
        const memRes = (await call()) as { success: boolean; pageSize?: number };
        expect(memRes.success).toBe(true);
        expect(memRes.pageSize).toBeGreaterThan(0);
      }

      for (const call of [
        () => mon["dbStats"]?.('"main"'),
        () => mon["databaseStats"]?.(["temp"]),
        () => mon["databaseStats"]?.(["", "temp"]),
        () => mon["databaseStats"]?.([{}, "temp"]),
        () => mon["databaseStats"]?.(new Set(["temp"])),
        () => mon["databaseStats"]?.(new Set(["", "temp"])),
        () => mon["databaseStats"]?.({ databaseName: "", database_name: "temp" }),
        () => mon["databaseStats"]?.({ database_name: "temp", databaseName: "" }),
        () => mon["databaseStats"]?.({ schema: "temp" }, { schema: "" }),
        () => mon["databaseStats"]?.(null, "temp"),
        () => mon["databaseStats"]?.(undefined, "temp"),
        () => mon["databaseStats"]?.("", "temp"),
        () => mon["databaseStats"]?.({}, "temp"),
      ]) {
        const statsRes = (await call()) as {
          success: boolean;
          stats?: { version: string; journalMode: string };
        };
        expect(statsRes.success).toBe(true);
        expect(statsRes.stats?.version).toBeDefined();
      }
    });
  });

  describe("sqlite_pragma_compile_options", () => {
    it("should support Code Mode object filter, positional filter, SQLITE_ prefix, wildcards, outer quotes, whitespace trimming, and parameter aliases", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const allRes = (await mon["pragmaCompileOptions"]?.()) as {
        success: boolean;
        options?: string[];
      };
      expect(allRes.success).toBe(true);
      expect(Array.isArray(allRes.options)).toBe(true);
      const sampleOption = allRes.options?.[0] ?? "ENABLE";
      const sampleSubstring = sampleOption.split("=")[0] ?? sampleOption;

      const featureSuffix = sampleSubstring.includes("_")
        ? (sampleSubstring.split("_").pop() ?? sampleSubstring)
        : sampleSubstring;

      for (const call of [
        () => mon["pragmaCompileOptions"]?.({ filter: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.(sampleSubstring),
        () => mon["compileOptions"]?.({ filter: sampleSubstring }),
        () => mon["compileOptions"]?.(sampleSubstring),
        () => mon["pragmaCompileOptions"]?.(`  ${sampleSubstring}  `),
        () => mon["pragmaCompileOptions"]?.(`SQLITE_${sampleSubstring}`),
        () => mon["pragmaCompileOptions"]?.(`SQLITE_${featureSuffix}`),
        () => mon["pragmaCompileOptions"]?.(`%SQLITE_${featureSuffix}%`),
        () => mon["pragmaCompileOptions"]?.(`%SQLITE___${featureSuffix}%`),
        () => mon["pragmaCompileOptions"]?.(`"SQLITE_${featureSuffix}"`),
        () => mon["pragmaCompileOptions"]?.(`%${sampleSubstring}%`),
        () => mon["pragmaCompileOptions"]?.(`*${sampleSubstring}*`),
        () => mon["pragmaCompileOptions"]?.(`"${sampleSubstring}"`),
        () => mon["pragmaCompileOptions"]?.(`'${sampleSubstring}'`),
        () => mon["pragmaCompileOptions"]?.(`[${sampleSubstring}]`),
        () => mon["pragmaCompileOptions"]?.(`\`${sampleSubstring}\``),
        () => mon["pragmaCompileOptions"]?.({ pattern: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ search: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ query: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ option: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ name: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ like: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ filterPattern: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ filter_pattern: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ compileOption: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ compile_option: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ optionName: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ option_name: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ filter: "", pattern: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ filter: '""', pattern: sampleSubstring }),
        () => mon["pragmaCompileOptions"]?.({ filter: { pattern: sampleSubstring } }),
        () => mon["pragmaCompileOptions"]?.({ filter: new Map([["pattern", sampleSubstring]]), search: null }),
        () => mon["pragmaCompileOptions"]?.(new Map([["filter", sampleSubstring]])),
        () => mon["pragmaCompileOptions"]?.([{ filter: sampleSubstring }]),
        () => mon["pragmaCompileOptions"]?.([{ filter: "" }, { pattern: sampleSubstring }]),
        () => mon["pragmaCompileOptions"]?.(new Set([{ filter: sampleSubstring }])),
        () => mon["pragmaCompileOptions"]?.(null, sampleSubstring),
        () => mon["pragmaCompileOptions"]?.("", sampleSubstring),
        () => mon["pragmaCompileOptions"]?.('""', sampleSubstring),
        () => mon["pragmaCompileOptions"]?.({}, sampleSubstring),
        () => mon["pragmaCompileOptions"]?.({}, { pattern: sampleSubstring }, null),
      ]) {
        const res = (await call()) as { success: boolean; options?: string[] };
        expect(res.success).toBe(true);
        expect(res.options).toContain(sampleOption);
      }

      for (const emptyVariant of [
        () => mon["pragmaCompileOptions"]?.([]),
        () => mon["pragmaCompileOptions"]?.(new Set()),
        () => mon["pragmaCompileOptions"]?.({ filter: [] }),
        () => mon["pragmaCompileOptions"]?.({ filter: new Set() }),
      ]) {
        const res = (await emptyVariant()) as { success: boolean; options?: string[] };
        expect(res.success).toBe(true);
        expect(res.options?.length).toBe(allRes.options?.length);
      }

      for (const wildcardAll of [
        "", "   ", '""', "''", "[]", "``", '"   "',
        "%", "*", "%%%", "***", "SQLITE_", "SQLITE_%", "SQLITE_*",
      ]) {
        const res = (await mon["pragmaCompileOptions"]?.({
          filter: wildcardAll,
        })) as {
          success: boolean;
          options?: string[];
        };
        expect(res.success).toBe(true);
        expect(res.options?.length).toBe(allRes.options?.length);
      }

      if (sampleSubstring.length >= 4) {
        const prefix = sampleSubstring.slice(0, 2);
        const suffix = sampleSubstring.slice(-2);
        const multiSegRes = (await mon["pragmaCompileOptions"]?.(
          `${prefix}%${suffix}`,
        )) as {
          success: boolean;
          options?: string[];
        };
        expect(multiSegRes.success).toBe(true);
        expect(multiSegRes.options).toContain(sampleOption);
      }
    });

    it("should return structured validation errors for invalid filter types, lengths, null bytes, or unknown keys", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      const bindings = api.createSandboxBindings();
      const mon = bindings["monitoring"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      for (const invalidCall of [
        () => mon["pragmaCompileOptions"]?.("A".repeat(101)),
        () => mon["pragmaCompileOptions"]?.("FTS\x00"),
        () => mon["pragmaCompileOptions"]?.(123),
        () => mon["pragmaCompileOptions"]?.(true),
        () => mon["pragmaCompileOptions"]?.(["FTS5"]),
        () => mon["pragmaCompileOptions"]?.({ filter: 123 }),
        () => mon["pragmaCompileOptions"]?.({ filter: "FTS\x00" }),
        () => mon["pragmaCompileOptions"]?.({ unknownKey: "FTS5" }),
      ]) {
        const res = (await invalidCall()) as {
          success: boolean;
          code?: string;
          category?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.category).toBe("validation");
      }
    });
  });
});
