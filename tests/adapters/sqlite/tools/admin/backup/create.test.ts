import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../../utils/test-adapter.js";

describe("Admin Tools - Backup Create & Vacuum Into", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  const testDbPath = path.resolve(process.cwd(), "tmp", "test_backup.db");
  const backupTarget = path.resolve(process.cwd(), "tmp", "backup_out.db");
  const vacuumTarget = path.resolve(process.cwd(), "tmp", "vacuum_out.db");

  beforeEach(async () => {
    // Ensure tmp dir exists
    const tmpDir = path.dirname(testDbPath);
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }

    // Clean up old files
    [testDbPath, backupTarget, vacuumTarget].forEach((f) => {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    });

    adapter = createTestAdapter();
    // Connect to a file DB so validateSameDirPath passes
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
      "CREATE TABLE test_data (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO test_data (val) VALUES ('hello')",
    );
  });

  afterEach(async () => {
    await adapter.disconnect();
    // Clean up files
    [testDbPath, backupTarget, vacuumTarget].forEach((f) => {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    });
  });

  describe("sqlite_backup", () => {
    it("should require targetPath", async () => {
      const res = (await tools.get("sqlite_backup")?.({})) as {
        success: boolean;
      };
      expect(res.success).toBe(false);
    });

    it("should reject path traversal in targetPath", async () => {
      const res = (await tools.get("sqlite_backup")?.({
        targetPath: "../outside.db",
      })) as { success: boolean; code: string; error: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");
    });

    it("should reject null bytes in path", async () => {
      const res = (await tools.get("sqlite_backup")?.({
        targetPath: "test\x00.db",
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");
    });

    it("should create a backup successfully", async () => {
      const res = (await tools.get("sqlite_backup")?.({
        targetPath: backupTarget,
      })) as { success: boolean; path: string };
      expect(res.success).toBe(true);
      expect(fs.existsSync(backupTarget)).toBe(true);
      expect(res.path).toBe(backupTarget);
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
        .get("sqlite_backup")
        ?.handler({ targetPath: "out.db" }, { scopes: ["admin"] } as any)) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");
      expect(res.error).toContain("not permitted for :memory:");

      await memAdapter.disconnect();
    });

    it("should preserve existing backup file when called inside an active transaction in WAL mode", async () => {
      await adapter.rawQuery("PRAGMA journal_mode = WAL");
      const firstBackup = (await tools.get("sqlite_backup")?.({
        targetPath: backupTarget,
      })) as { success: boolean };
      expect(firstBackup.success).toBe(true);
      expect(fs.existsSync(backupTarget)).toBe(true);

      await adapter.rawQuery("BEGIN TRANSACTION");
      try {
        const txBackup = (await tools.get("sqlite_backup")?.({
          targetPath: backupTarget,
        })) as { success: boolean; code?: string };
        expect(txBackup.success).toBe(false);
        expect(txBackup.code).toBe("TRANSACTION_CONFLICT");
        expect(fs.existsSync(backupTarget)).toBe(true);
      } finally {
        await adapter.rawQuery("ROLLBACK");
      }
    });

    it("should accept outputPath, filePath, filepath, path, and backupPath parameter aliases", async () => {
      const res = (await tools.get("sqlite_backup")?.({
        filePath: backupTarget,
      })) as { success: boolean; path?: string };
      expect(res.success).toBe(true);
      expect(res.path).toBe(backupTarget);

      if (fs.existsSync(backupTarget)) fs.unlinkSync(backupTarget);
      const aliasRes = (await tools.get("sqlite_backup")?.({
        backupPath: backupTarget,
      })) as { success: boolean; path?: string };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.path).toBe(backupTarget);

      if (fs.existsSync(backupTarget)) fs.unlinkSync(backupTarget);
      const destRes = (await tools.get("sqlite_backup")?.({
        destination: backupTarget,
      })) as { success: boolean; path?: string };
      expect(destRes.success).toBe(true);
      expect(destRes.path).toBe(backupTarget);
    });

    it("should reject directory target path with IS_DIRECTORY", async () => {
      const dirTarget = path.resolve(process.cwd(), "tmp", "dir_target.db");
      fs.mkdirSync(dirTarget, { recursive: true });
      try {
        const res = (await tools.get("sqlite_backup")?.({
          targetPath: dirTarget,
        })) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("IS_DIRECTORY");
      } finally {
        fs.rmSync(dirTarget, { recursive: true, force: true });
      }
    });

    it("should reject non-database file extensions (.sql, .csv)", async () => {
      const sqlTarget = path.resolve(process.cwd(), "tmp", "backup_bad.sql");
      const res = (await tools.get("sqlite_backup")?.({
        targetPath: sqlTarget,
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_DATABASE_FILE");
    });

    it("should reject backing up over a currently attached database file", async () => {
      await tools.get("sqlite_backup")?.({ targetPath: backupTarget });
      await tools.get("sqlite_attach_database")?.({
        filepath: backupTarget,
        alias: "attached_bak",
      });
      try {
        const res = (await tools.get("sqlite_backup")?.({
          targetPath: backupTarget,
        })) as { success: boolean; code?: string; error?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.error).toContain("attached database file");
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "attached_bak" });
      }
    });
  });

  describe("sqlite_analyze dotted table names", () => {
    it("should analyze an unquoted table containing a literal dot in its name", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      const res = (await tools.get("sqlite_analyze")?.({
        table: "dot.test",
      })) as { success: boolean; message?: string };
      expect(res.success).toBe(true);
      expect(res.message).toBe("Table 'dot.test' analyzed");
    });

    it("should analyze leading-dot tables, dotted temp tables, and support tableName/target/schema aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_analyze" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "dot.temp_analyze" (id INTEGER PRIMARY KEY, val TEXT)',
      );

      const leadRes = (await tools.get("sqlite_analyze")?.({
        tableName: ".lead_analyze",
      })) as { success: boolean; message?: string };
      expect(leadRes.success).toBe(true);
      expect(leadRes.message).toBe("Table '.lead_analyze' analyzed");

      const tempDotRes = (await tools.get("sqlite_analyze")?.({
        target: "dot.temp_analyze",
      })) as { success: boolean; message?: string };
      expect(tempDotRes.success).toBe(true);
      expect(tempDotRes.message).toBe("Table 'dot.temp_analyze' analyzed");

      const schemaOnlyRes = (await tools.get("sqlite_analyze")?.({
        schema: "main",
      })) as { success: boolean; message?: string };
      expect(schemaOnlyRes.success).toBe(true);
      expect(schemaOnlyRes.message).toBe("Table 'main' analyzed");
    });

    it("should analyze unquoted tables in main starting with main. or temp. and support db/alias schema aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "main.dot_an" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "temp.in_main_an" (id INTEGER PRIMARY KEY, val TEXT)',
      );

      const mainDotRes = (await tools.get("sqlite_analyze")?.({
        table: "main.dot_an",
      })) as { success: boolean; message?: string };
      expect(mainDotRes.success).toBe(true);
      expect(mainDotRes.message).toBe("Table 'main.dot_an' analyzed");

      const tempInMainRes = (await tools.get("sqlite_analyze")?.({
        table: "temp.in_main_an",
      })) as { success: boolean; message?: string };
      expect(tempInMainRes.success).toBe(true);
      expect(tempInMainRes.message).toBe("Table 'temp.in_main_an' analyzed");

      const dbAliasRes = (await tools.get("sqlite_analyze")?.({
        table: "test_data",
        db: "main",
      })) as { success: boolean; message?: string };
      expect(dbAliasRes.success).toBe(true);
      expect(dbAliasRes.message).toBe("Table 'main.test_data' analyzed");
    });

    it("should reject invalid identifiers and nonexistent schemas in sqlite_analyze", async () => {
      const emptySchemaRes = (await tools.get("sqlite_analyze")?.({
        table: '""."test_data"',
      })) as { success: boolean; code?: string };
      expect(emptySchemaRes.success).toBe(false);
      expect(emptySchemaRes.code).toBe("INVALID_IDENTIFIER");

      const trailingDotSchemaRes = (await tools.get("sqlite_analyze")?.({
        schema: "main.",
      })) as { success: boolean; code?: string };
      expect(trailingDotSchemaRes.success).toBe(false);
      expect(trailingDotSchemaRes.code).toBe("INVALID_IDENTIFIER");

      const badSchemaOnlyRes = (await tools.get("sqlite_analyze")?.({
        schema: "nonexistent_db",
      })) as { success: boolean; code?: string };
      expect(badSchemaOnlyRes.success).toBe(false);
      expect(badSchemaOnlyRes.code).toBe("DATABASE_NOT_FOUND");
    });

    it("should include database alias in details.resourceName when schema does not exist", async () => {
      const res = (await tools.get("sqlite_analyze")?.({
        table: "badschema.nonexistent",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.details?.resourceName).toBe("badschema");

      await tools.get("sqlite_attach_database")?.({
        filepath: ":memory:",
        alias: "att_an",
      });
      try {
        const directNoSwapRes = (await tools.get("sqlite_analyze")?.({
          table: "att_an",
          schema: "missing_tbl",
        })) as {
          success: boolean;
          code?: string;
          details?: { resourceName?: string };
        };
        expect(directNoSwapRes.success).toBe(false);
        expect(directNoSwapRes.code).toBe("DATABASE_NOT_FOUND");
        expect(directNoSwapRes.details?.resourceName).toBe("missing_tbl");

        const analyzeTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_analyze");
        const swappedMissingRes = (await analyzeTool?.handler(
          {
            table: "att_an",
            schema: "missing_tbl",
          },
          {
            timestamp: new Date(),
            requestId: "cm-swapped-analyze",
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          },
        )) as {
          success: boolean;
          code?: string;
          details?: { resourceName?: string };
        };
        expect(swappedMissingRes.success).toBe(false);
        expect(swappedMissingRes.code).toBe("TABLE_NOT_FOUND");
        expect(swappedMissingRes.details?.resourceName).toBe("missing_tbl");
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "att_an" });
      }
    });
  });

  describe("sqlite_vacuum_into", () => {
    it("should require outputPath", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({})) as {
        success: boolean;
      };
      expect(res.success).toBe(false);
    });

    it("should reject path traversal", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: "../outside.db",
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SECURITY_ERROR");
    });

    it("should vacuum into a new file", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
      })) as { success: boolean; sizeBytes?: number };
      expect(res.success).toBe(true);
      expect(fs.existsSync(vacuumTarget)).toBe(true);
      expect(res.sizeBytes).toBeGreaterThan(0);
    });

    it("should accept targetPath and database parameter aliases", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        targetPath: vacuumTarget,
        database: "main",
      })) as { success: boolean; outputPath?: string };
      expect(res.success).toBe(true);
      expect(fs.existsSync(vacuumTarget)).toBe(true);
      expect(res.outputPath).toBe(vacuumTarget);
    });

    it("should reject non-database file extensions (.sql, .csv)", async () => {
      const sqlTarget = path.resolve(process.cwd(), "tmp", "vacuum_bad.sql");
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: sqlTarget,
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_DATABASE_FILE");
    });

    it("should populate details.resourceName when target schema does not exist", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: "nonexistent_schema",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.details?.resourceName).toBe("nonexistent_schema");
    });

    it("should accept db alias and unquote outer-quoted schema identifiers", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        path: vacuumTarget,
        db: '"main"',
      })) as { success: boolean; outputPath?: string };
      expect(res.success).toBe(true);
      expect(fs.existsSync(vacuumTarget)).toBe(true);
      expect(res.outputPath).toBe(vacuumTarget);

      fs.unlinkSync(vacuumTarget);

      const bracketRes = (await tools.get("sqlite_vacuum_into")?.({
        filePath: vacuumTarget,
        alias: "[main]",
      })) as { success: boolean; outputPath?: string };
      expect(bracketRes.success).toBe(true);
      expect(fs.existsSync(vacuumTarget)).toBe(true);
    });

    it("should unquote outer-quoted nonexistent schema in details.resourceName", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: '"nonexistent_quoted"',
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.details?.resourceName).toBe("nonexistent_quoted");
    });

    it("should reject empty-quoted or null-byte schema identifiers with VALIDATION_ERROR", async () => {
      const emptyQuoted = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: '""',
      })) as { success: boolean; code?: string };
      expect(emptyQuoted.success).toBe(false);
      expect(emptyQuoted.code).toBe("VALIDATION_ERROR");

      const nullByte = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: "bad\x00schema",
      })) as { success: boolean; code?: string };
      expect(nullByte.success).toBe(false);
      expect(nullByte.code).toBe("VALIDATION_ERROR");

      const trailingDot = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: "main.",
      })) as { success: boolean; code?: string };
      expect(trailingDot.success).toBe(false);
      expect(trailingDot.code).toBe("VALIDATION_ERROR");

      const middleDot = (await tools.get("sqlite_vacuum_into")?.({
        backupPath: vacuumTarget,
        schema: "main.sub",
      })) as { success: boolean; code?: string; category?: string };
      expect(middleDot.success).toBe(false);
      expect(middleDot.code).toBe("VALIDATION_ERROR");
      expect(middleDot.category).toBe("validation");
    });

    it("should reject vacuuming the temp schema instead of silently succeeding without creating a file", async () => {
      const tempRes = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        schema: "temp",
      })) as { success: boolean; code?: string; error?: string };
      expect(tempRes.success).toBe(false);
      expect(tempRes.code).toBe("VALIDATION_ERROR");
      expect(tempRes.error).toContain("Cannot vacuum the temp database");
      expect(fs.existsSync(vacuumTarget)).toBe(false);
    });

    it("should ignore blank optional alias fields when canonical fields are provided in Direct MCP and gate Code Mode heuristics behind isCodeMode", async () => {
      const res = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: vacuumTarget,
        targetPath: "",
        schema: "main",
        database: "",
      })) as { success: boolean; outputPath?: string };
      expect(res.success).toBe(true);
      expect(res.outputPath).toBe(vacuumTarget);
      expect(fs.existsSync(vacuumTarget)).toBe(true);

      const emptyQuotedPath = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: '""',
      })) as { success: boolean; code?: string };
      expect(emptyQuotedPath.success).toBe(false);
      expect(emptyQuotedPath.code).toBe("SECURITY_ERROR");

      fs.unlinkSync(vacuumTarget);

      // Direct MCP rejects Code-Mode-only quotes, snake_case, containers, tuples, and blank canonical overrides
      const directQuoted = (await tools.get("sqlite_vacuum_into")?.({
        outputPath: `"${vacuumTarget}"`,
      })) as { success: boolean; code?: string };
      expect(directQuoted.success).toBe(false);
      expect(directQuoted.code).toBe("SECURITY_ERROR");
      expect(fs.existsSync(vacuumTarget)).toBe(false);

      for (const directInvalid of [
        { output_path: vacuumTarget },
        { outputPath: "", targetPath: vacuumTarget },
        { outputPath: vacuumTarget, schema: "", database: "main" },
        ["main", vacuumTarget],
        {
          outputPath: new Set([vacuumTarget]),
          schema: "[]",
          database: ["main"],
        },
      ]) {
        const directRes = (await tools.get("sqlite_vacuum_into")?.(
          directInvalid,
        )) as { success: boolean; code?: string };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
      }

      const vacuumIntoTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_vacuum_into");
      const cmCtx = {
        timestamp: new Date(),
        requestId: "cm-vac-into",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      const cmQuotedRes = (await vacuumIntoTool?.handler(
        {
          outputPath: `"${vacuumTarget}"`,
          targetPath: "",
          schema: "main",
          database: "",
        },
        cmCtx,
      )) as { success: boolean; outputPath?: string };
      expect(cmQuotedRes.success).toBe(true);
      expect(cmQuotedRes.outputPath).toBe(vacuumTarget);
      expect(fs.existsSync(vacuumTarget)).toBe(true);
      fs.unlinkSync(vacuumTarget);

      const mapSetRes = (await vacuumIntoTool?.handler(
        ["main", vacuumTarget],
        cmCtx,
      )) as { success: boolean; outputPath?: string };
      expect(mapSetRes.success).toBe(true);
      expect(mapSetRes.outputPath).toBe(vacuumTarget);

      fs.unlinkSync(vacuumTarget);

      const singleSetFieldsRes = (await vacuumIntoTool?.handler(
        {
          outputPath: new Set([vacuumTarget]),
          schema: "",
          database: ["main"],
        },
        cmCtx,
      )) as { success: boolean; outputPath?: string };
      expect(singleSetFieldsRes.success).toBe(true);
      expect(singleSetFieldsRes.outputPath).toBe(vacuumTarget);

      const quotedEmptySchemaRes = (await vacuumIntoTool?.handler(
        {
          outputPath: new Set([vacuumTarget]),
          schema: "[]",
          database: ["main"],
        },
        cmCtx,
      )) as { success: boolean; code?: string };
      expect(quotedEmptySchemaRes.success).toBe(false);
      expect(quotedEmptySchemaRes.code).toBe("VALIDATION_ERROR");
    });

    it("rejects sqlite_vacuum_into in an active transaction and rejects directory backup targets (D-H2)", async () => {
      const dirTarget = path.join(path.dirname(backupTarget), "dir_target_d_h2");
      fs.mkdirSync(dirTarget, { recursive: true });
      try {
        const dirBackupRes = (await tools.get("sqlite_backup")?.({
          targetPath: dirTarget,
        })) as { success: boolean };
        expect(dirBackupRes.success).toBe(false);
        expect(fs.statSync(dirTarget).isDirectory()).toBe(true);
      } finally {
        fs.rmSync(dirTarget, { recursive: true, force: true });
      }

      await adapter.rawQuery("BEGIN TRANSACTION");
      try {
        const txVacRes = (await tools.get("sqlite_vacuum_into")?.({
          outputPath: vacuumTarget,
        })) as { success: boolean; code?: string };
        expect(txVacRes.success).toBe(false);
        expect(txVacRes.code).toBe("TRANSACTION_CONFLICT");
      } finally {
        await adapter.rawQuery("ROLLBACK");
      }
    });
  });
});
