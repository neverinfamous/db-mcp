import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../../utils/test-adapter.js";

describe("Admin Tools - Dump", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  const testDbPath = path.resolve(process.cwd(), "tmp", "test_dump.db");
  const dumpTarget = path.resolve(process.cwd(), "tmp", "dump_out.sql");

  beforeEach(async () => {
    // Ensure tmp dir exists
    const tmpDir = path.dirname(testDbPath);
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }

    // Clean up old files
    [testDbPath, dumpTarget].forEach((f) => {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    });

    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: testDbPath,
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }

    await adapter.executeWriteQuery(
      "CREATE TABLE test_data (id INTEGER PRIMARY KEY, num INTEGER, flag BOOLEAN, str TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO test_data (num, flag, str) VALUES (42, true, 'hello ''world''')",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO test_data (num, flag, str) VALUES (NULL, false, NULL)",
    );
  });

  afterEach(async () => {
    await adapter.disconnect();
    // Clean up files
    [testDbPath, dumpTarget].forEach((f) => {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    });
  });

  describe("sqlite_dump", () => {
    it("should require outputPath", async () => {
      const res = (await tools.get("sqlite_dump")?.({})) as {
        success: boolean;
      };
      expect(res.success).toBe(false);
    });

    it("should reject path traversal in outputPath", async () => {
      const res = (await tools.get("sqlite_dump")?.({
        outputPath: "../outside.sql",
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");
    });

    it("should reject in-memory databases", async () => {
      const memAdapter = createTestAdapter();
      await memAdapter.connect({
        type: "sqlite",
        connectionString: ":memory:",
      });
      const memTools = new Map();
      memAdapter.getToolDefinitions().forEach((t) => memTools.set(t.name, t));

      const res = (await memTools
        .get("sqlite_dump")
        ?.handler({ outputPath: "out.sql" }, { scopes: ["admin"] } as any)) as {
        success: boolean;
        code: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");

      await memAdapter.disconnect();
    });

    it("should dump schema and data successfully", async () => {
      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
      })) as { success: boolean; path: string };
      expect(res.success).toBe(true);
      expect(fs.existsSync(dumpTarget)).toBe(true);
      expect(res.path).toBe(dumpTarget);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      // Check for table creation
      expect(dumpContent).toContain("CREATE TABLE test_data");
      // Check for data insert with escaped string and boolean logic
      expect(dumpContent).toContain("hello ''world''");
      expect(dumpContent).toContain("42");
      expect(dumpContent).toContain("NULL");
      // Check transaction wrapper
      expect(dumpContent).toContain("BEGIN TRANSACTION;");
      expect(dumpContent).toContain("COMMIT;");
    });

    it("should accept targetPath parameter alias", async () => {
      const res = (await tools.get("sqlite_dump")?.({
        targetPath: dumpTarget,
      })) as { success: boolean; path: string };
      expect(res.success).toBe(true);
      expect(fs.existsSync(dumpTarget)).toBe(true);
      expect(res.path).toBe(dumpTarget);
    });

    it("should reject non-SQL file extensions (.db, .csv)", async () => {
      const dbTarget = path.resolve(process.cwd(), "tmp", "dump_bad.db");
      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dbTarget,
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_DUMP_FILE");
    });

    it("should handle trailing line comments in DDL, shadowed _rowid_ columns, and WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE VIEW v_comment AS SELECT 1 AS x -- trailing comment",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_rowid (id INTEGER PRIMARY KEY, _rowid_ TEXT, rowid TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO shadow_rowid VALUES (1, 'custom_rowid', 'custom_rowid_2')",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE wor_tbl (k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wor_tbl VALUES ('k1', X'CAFE')",
      );

      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      // Semicolon must be on a new line after a trailing -- comment
      expect(dumpContent).toContain("-- trailing comment\n;\n");
      expect(dumpContent).toContain(
        `INSERT INTO "shadow_rowid" ("id", "_rowid_", "rowid") VALUES (1, 'custom_rowid', 'custom_rowid_2');`,
      );
      expect(dumpContent).toContain(
        `INSERT INTO "wor_tbl" ("k", "v") VALUES ('k1', x'cafe');`,
      );
    });

    it("should exclude generated columns from INSERT statements and handle tables shadowing rowid, _rowid_, and oid", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE gen_and_shadow (
          rowid TEXT PRIMARY KEY,
          _rowid_ TEXT,
          oid INTEGER,
          gen_virt TEXT GENERATED ALWAYS AS (rowid || '_' || _rowid_) VIRTUAL,
          gen_stored TEXT GENERATED ALWAYS AS (upper(rowid)) STORED
        )
      `);
      await adapter.executeWriteQuery(
        "INSERT INTO gen_and_shadow (rowid, _rowid_, oid) VALUES ('r1', 'sub1', 10)",
      );

      const res = (await tools.get("sqlite_dump")?.({
        path: dumpTarget,
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      expect(dumpContent).toContain(
        `INSERT INTO "gen_and_shadow" ("rowid", "_rowid_", "oid") VALUES ('r1', 'sub1', 10);`,
      );
      expect(dumpContent).not.toContain(`"gen_virt"`);
      expect(dumpContent).not.toContain(`"gen_stored"`);
    });

    it("should encode NUL bytes via char(0) concatenation and skip data INSERTs for fts5vocab virtual tables", async () => {
      await adapter.executeWriteQuery(
        "INSERT INTO test_data (num, flag, str) VALUES (99, true, 'before' || char(0) || 'after')",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE ft_base USING fts5(body)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO ft_base (body) VALUES ('hello world')",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE ft_vocab USING fts5vocab('ft_base', 'row')",
      );

      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      expect(dumpContent).toContain("'before' || char(0) || 'after'");
      expect(dumpContent.includes("\0")).toBe(false);
      expect(dumpContent).toContain("CREATE VIRTUAL TABLE ft_vocab USING fts5vocab");
      expect(dumpContent).not.toContain('INSERT INTO "ft_vocab"');
    });

    it("should not allow TEMP tables to shadow main tables, should preserve sqlite3_* user tables, and should survive orphaned external-content FTS5 tables", async () => {
      // 1. TEMP table shadowing main.test_data with completely different schema
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE test_data (only_in_temp INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.test_data VALUES (999999)",
      );

      // 2. User table starting with 'sqlite' + non-underscore character
      await adapter.executeWriteQuery(
        "CREATE TABLE sqlite3_logs (id INTEGER PRIMARY KEY, msg TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO sqlite3_logs VALUES (1, 'retained_log')",
      );

      // 3. Orphaned external-content FTS5 table whose content table was dropped
      await adapter.executeWriteQuery(
        "CREATE TABLE orphan_src (id INTEGER PRIMARY KEY, body TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE orphan_fts USING fts5(body, content='orphan_src', content_rowid='id')",
      );
      await adapter.executeWriteQuery("DROP TABLE orphan_src");

      const res = (await tools.get("sqlite_dump")?.({
        dumpPath: dumpTarget,
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      // Main test_data rows must be dumped, NOT temp.test_data
      expect(dumpContent).toContain(
        `INSERT INTO "test_data" ("id", "num", "flag", "str") VALUES`,
      );
      expect(dumpContent).not.toContain("only_in_temp");
      expect(dumpContent).not.toContain("999999");

      // sqlite3_logs DDL and data must be included
      expect(dumpContent).toContain("CREATE TABLE sqlite3_logs");
      expect(dumpContent).toContain(
        `INSERT INTO "sqlite3_logs" ("id", "msg") VALUES (1, 'retained_log');`,
      );

      // Orphaned FTS5 table DDL is dumped without crashing the dump
      expect(dumpContent).toContain("CREATE VIRTUAL TABLE orphan_fts");
    });

    it("should defer CREATE TRIGGER until after INSERT INTO statements and strip null alias fields", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ref_id INTEGER UNIQUE)",
      );
      await adapter.executeWriteQuery(
        "CREATE TRIGGER trg_test_audit AFTER INSERT ON test_data BEGIN INSERT INTO audit_log (ref_id) VALUES (NEW.id); END",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO test_data (num, flag, str) VALUES (77, true, 'triggered')",
      );

      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        targetPath: null,
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      const insertIdx = dumpContent.indexOf('INSERT INTO "test_data"');
      const triggerIdx = dumpContent.indexOf("CREATE TRIGGER trg_test_audit");
      expect(insertIdx).toBeGreaterThan(-1);
      expect(triggerIdx).toBeGreaterThan(insertIdx);
    });

    it("should ignore blank alias fields, preserve FTS5 rowids, and support schema dumping in Direct MCP", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE ext_src (id INTEGER PRIMARY KEY, body TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO ext_src (id, body) VALUES (10, 'ten doc'), (25, 'twentyfive doc')",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE ext_fts USING fts5(body, content='ext_src', content_rowid='id')",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO ext_fts (rowid, body) VALUES (10, 'ten doc'), (25, 'twentyfive doc')",
      );

      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        targetPath: "",
        filePath: "",
        schema: "main",
        database: "",
      })) as { success: boolean; path?: string };
      expect(res.success).toBe(true);
      expect(res.path).toBe(dumpTarget);

      const dumpContent = fs.readFileSync(dumpTarget, "utf8");
      expect(dumpContent).toContain(
        `INSERT INTO "ext_fts" ("rowid", "body") VALUES (10, 'ten doc'), (25, 'twentyfive doc');`,
      );

      // Verify schema error handling (unquoted dot and nonexistent schema)
      fs.unlinkSync(dumpTarget);

      const badDotSchema = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        schema: "main.sub",
      })) as { success: boolean; code?: string };
      expect(badDotSchema.success).toBe(false);
      expect(badDotSchema.code).toBe("VALIDATION_ERROR");

      const missingSchema = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        schema: "nonexistent_attached",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(missingSchema.success).toBe(false);
      expect(missingSchema.code).toBe("DATABASE_NOT_FOUND");
      expect(missingSchema.details?.resourceName).toBe("nonexistent_attached");

      // Verify dumping from temp schema
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_only_dump (id INTEGER PRIMARY KEY, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.temp_only_dump VALUES (42, 'from_temp')",
      );
      const tempDumpRes = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        schema: "temp",
      })) as { success: boolean };
      expect(tempDumpRes.success).toBe(true);
      const tempDumpContent = fs.readFileSync(dumpTarget, "utf8");
      expect(tempDumpContent).toContain("CREATE TABLE temp_only_dump");
      expect(tempDumpContent).toContain(
        `INSERT INTO "temp_only_dump" ("id", "label") VALUES (42, 'from_temp');`,
      );
      expect(tempDumpContent).not.toContain('INSERT INTO "test_data"');
    });

    it("should gate Map/Set/Array inputs, quote unwrapping, snake_case, and blank canonical overrides behind isCodeMode", async () => {
      const directQuoted = (await tools.get("sqlite_dump")?.({
        outputPath: `"${dumpTarget}"`,
      })) as { success: boolean; code?: string };
      expect(directQuoted.success).toBe(false);
      expect(directQuoted.code).toBe("SECURITY_ERROR");
      expect(fs.existsSync(dumpTarget)).toBe(false);

      for (const directInvalid of [
        { dump_path: dumpTarget },
        { outputPath: "", dumpPath: dumpTarget },
        { outputPath: dumpTarget, schema: "", database: "main" },
        ["main", dumpTarget],
        new Map<string, unknown>([
          ["outputPath", new Set([dumpTarget])],
          ["schema", "[]"],
          ["database", ["main"]],
        ]),
      ]) {
        const directRes = (await tools.get("sqlite_dump")?.(directInvalid)) as {
          success: boolean;
          code?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
      }

      const dumpTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_dump");
      const cmCtx = {
        timestamp: new Date(),
        requestId: "cm-dump",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      const quotedRes = (await dumpTool?.handler(
        {
          outputPath: `"${dumpTarget}"`,
          targetPath: "",
          schema: "main",
          database: "",
        },
        cmCtx,
      )) as { success: boolean; path?: string };
      expect(quotedRes.success).toBe(true);
      expect(quotedRes.path).toBe(dumpTarget);
      fs.unlinkSync(dumpTarget);

      const tupleRes = (await dumpTool?.handler(
        ["main", dumpTarget],
        cmCtx,
      )) as { success: boolean; path?: string };
      expect(tupleRes.success).toBe(true);
      expect(tupleRes.path).toBe(dumpTarget);
      fs.unlinkSync(dumpTarget);

      const mapRes = (await dumpTool?.handler(
        new Map<string, unknown>([
          ["outputPath", new Set([dumpTarget])],
          ["schema", ""],
          ["database", ["main"]],
        ]),
        cmCtx,
      )) as { success: boolean; path?: string };
      expect(mapRes.success).toBe(true);
      expect(mapRes.path).toBe(dumpTarget);

      const quotedEmptyMapRes = (await dumpTool?.handler(
        new Map<string, unknown>([
          ["outputPath", new Set([dumpTarget])],
          ["schema", "[]"],
          ["database", ["main"]],
        ]),
        cmCtx,
      )) as { success: boolean; code?: string };
      expect(quotedEmptyMapRes.success).toBe(false);
      expect(quotedEmptyMapRes.code).toBe("VALIDATION_ERROR");
    });

    it("should reject sqlite_dump for an unattached database schema (D-H2/D-M3)", async () => {
      const res = (await tools.get("sqlite_dump")?.({
        outputPath: dumpTarget,
        schema: "nonexistent_attached_db",
      })) as { success: boolean; code?: string };

      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(fs.existsSync(dumpTarget)).toBe(false);
    });
  });
});
