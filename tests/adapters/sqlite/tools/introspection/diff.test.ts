import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import {
  SchemaDiffSchema,
  SchemaDiffValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Introspection Tools - Schema Diff", () => {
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
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }

    // Set up initial schema for diffing
    await adapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT);",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_users_name ON users(name);",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_users AS SELECT * FROM users;",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER trig_users AFTER INSERT ON users BEGIN SELECT 1; END;",
    );
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_schema_diff", () => {
    it("should require baseline and target", async () => {
      const res = (await tools.get("sqlite_schema_diff")?.({})) as {
        success: boolean;
        error: string;
      };
      expect(res.success).toBe(false);
      expect(res.error).toContain("Invalid input");
    });

    it("should detect no changes if schema is unmodified", async () => {
      const res = (await tools.get("sqlite_schema_diff")?.({
        baseline: "current",
        target: "current",
      })) as { success: boolean; summary: any };
      expect(res.success).toBe(true);
      expect(res.summary.totalChanges).toBe(0);
      expect(res.summary.severity).toBe("none");
    });

    it("should detect added table and modified severity", async () => {
      const baselineSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      // Modify schema
      await adapter.executeWriteQuery("CREATE TABLE new_table (id INTEGER)");

      const targetSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      const res = (await tools.get("sqlite_schema_diff")?.({
        baseline: baselineSnapshot.snapshot,
        target: targetSnapshot.snapshot,
      })) as { success: boolean; summary: any; sections: any };

      expect(res.success).toBe(true);
      expect(res.summary.totalChanges).toBeGreaterThan(0);
      expect(res.summary.added).toBeGreaterThan(0);
      expect(res.summary.severity).toBe("low"); // backward compatible addition
      expect(res.sections.tables.added.map((t: any) => t.name)).toContain(
        "new_table",
      );
    });

    it("should detect removed view and index, severity high", async () => {
      const baselineSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      await adapter.executeWriteQuery("DROP VIEW v_users");
      await adapter.executeWriteQuery("DROP INDEX idx_users_name");

      const targetSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      const res = (await tools.get("sqlite_schema_diff")?.({
        baseline: baselineSnapshot.snapshot,
        target: targetSnapshot.snapshot,
      })) as { success: boolean; summary: any; sections: any };

      expect(res.success).toBe(true);
      expect(res.summary.removed).toBeGreaterThan(0);
      expect(res.summary.severity).toBe("high"); // breaking changes
      expect(res.sections.views.removed.map((v: any) => v.name)).toContain(
        "v_users",
      );
      expect(res.sections.indexes.removed.map((i: any) => i.name)).toContain(
        "idx_users_name",
      );
    });

    it("should detect modified table column", async () => {
      const baselineSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      // SQLite altering columns isn't fully supported via ALTER TABLE type changes,
      // but we can simulate a drop/recreate or just add a column to test 'modified'
      await adapter.executeWriteQuery(
        "ALTER TABLE users ADD COLUMN age INTEGER",
      );

      const targetSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;

      const res = (await tools.get("sqlite_schema_diff")?.({
        baseline: baselineSnapshot.snapshot,
        target: targetSnapshot.snapshot,
      })) as { success: boolean; summary: any; sections: any };

      expect(res.success).toBe(true);
      expect(res.summary.modified).toBeGreaterThan(0); // The table itself is modified

      const usersTableChange = res.sections.tables.modified.find(
        (t: any) => t.name === "users",
      );
      expect(usersTableChange).toBeDefined();
      expect(
        usersTableChange.changes.find(
          (c: any) => c.type === "column_added" && c.column === "age",
        ),
      ).toBeDefined();
    });

    it("should allow partial section diffs", async () => {
      const baselineSnapshot = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as any;
      await adapter.executeWriteQuery("CREATE TABLE partial_test (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_partial ON partial_test(id)",
      );

      const res = (await tools.get("sqlite_schema_diff")?.({
        baseline: baselineSnapshot.snapshot,
        target: "current",
        sections: ["indexes"],
      })) as { success: boolean; sections: any };

      expect(res.success).toBe(true);
      expect(res.sections.tables).toBeUndefined(); // tables wasn't requested
      expect(res.sections.indexes).toBeDefined();
      expect(res.sections.indexes.added.map((i: any) => i.name)).toContain(
        "idx_partial",
      );
    });

    it("should support optional columnCount and trimmed column types in Direct MCP and parameter aliases in Code Mode", async () => {
      const directRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: " INTEGER ", nullable: false, primaryKey: true },
                { name: "name", type: "TEXT", nullable: true, primaryKey: false },
              ],
            },
          ],
        },
        target: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: "integer", nullable: false, primaryKey: true },
                { name: "name", type: "VARCHAR(100)", nullable: false, primaryKey: false },
              ],
            },
          ],
        },
        sections: ["tables"],
      })) as {
        success: boolean;
        sections: {
          tables: {
            modified: { name: string; changes: { type: string; column?: string }[] }[];
          };
        };
        summary: { severity: string; modified: number };
      };

      expect(directRes.success).toBe(true);
      expect(directRes.summary.modified).toBe(1);
      expect(directRes.summary.severity).toBe("medium");
      const directChanges = directRes.sections.tables.modified[0]?.changes ?? [];
      expect(directChanges.some((c) => c.column === "id")).toBe(false);
      expect(
        directChanges.some((c) => c.column === "name" && c.type === "column_type_changed"),
      ).toBe(true);

      const res = (await codeModeTools.get("sqlite_schema_diff")?.({
        from: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: " INTEGER ", nullable: false, primaryKey: true },
                { name: "name", type: "TEXT", nullable: true, primaryKey: false },
              ],
            },
          ],
        },
        to: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: "integer", nullable: false, primaryKey: true },
                { name: "name", type: "VARCHAR(100)", nullable: false, primaryKey: false },
              ],
            },
          ],
        },
        section: "TABLES, ",
      })) as {
        success: boolean;
        sections: {
          tables: {
            modified: { name: string; changes: { type: string; column?: string }[] }[];
          };
        };
        summary: { severity: string; modified: number };
      };

      expect(res.success).toBe(true);
      expect(res.summary.modified).toBe(1);
      expect(res.summary.severity).toBe("medium");
      const changes = res.sections.tables.modified[0]?.changes ?? [];
      // 'id' type (" INTEGER " vs "integer") should NOT be flagged after trim
      expect(changes.some((c) => c.column === "id")).toBe(false);
      // 'name' type and nullable should be flagged
      expect(
        changes.some((c) => c.column === "name" && c.type === "column_type_changed"),
      ).toBe(true);
      expect(
        changes.some((c) => c.column === "name" && c.type === "column_nullable_changed"),
      ).toBe(true);
    });

    it("should infer sections from partial snapshots in Direct MCP and normalize case/whitespace/JSON endpoints in Code Mode", async () => {
      const partialSnap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables"],
      })) as { snapshot: Record<string, unknown> };

      const directPartialRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: partialSnap.snapshot,
        target: "current",
        excludeSystemTables: true,
      })) as {
        success: boolean;
        sections: Record<string, unknown>;
        summary: { totalChanges: number; severity: string };
      };
      expect(directPartialRes.success).toBe(true);
      expect(Object.keys(directPartialRes.sections)).toEqual(["tables"]);
      expect(directPartialRes.summary.totalChanges).toBe(0);
      expect(directPartialRes.summary.severity).toBe("none");

      const directLightweightRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: "current",
        target: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: "INTEGER", primaryKey: true },
                { name: "name" },
              ],
            },
          ],
        },
        excludeSystemTables: true,
      })) as {
        success: boolean;
        summary: { totalChanges: number; severity: string };
      };
      expect(directLightweightRes.success).toBe(true);
      expect(directLightweightRes.summary.totalChanges).toBeGreaterThan(0);

      const res = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: JSON.stringify(partialSnap),
        target: "  CURRENT  ",
        excludeSystem: true,
      })) as {
        success: boolean;
        sections: Record<string, unknown>;
        summary: { totalChanges: number; severity: string };
      };

      expect(res.success).toBe(true);
      expect(Object.keys(res.sections)).toEqual(["tables"]);
      expect(res.summary.totalChanges).toBe(0);
      expect(res.summary.severity).toBe("none");

      const lightweightRes = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: "'current'",
        target: {
          tables: [
            {
              name: "users",
              columns: [
                { name: "id", type: "INTEGER", primaryKey: true },
                { name: "name" },
              ],
            },
          ],
        },
        exclude_system_tables: true,
      })) as {
        success: boolean;
        summary: { totalChanges: number; severity: string };
      };
      expect(lightweightRes.success).toBe(true);
      expect(lightweightRes.summary.totalChanges).toBeGreaterThan(0);
    });

    it("should handle name-only snapshots in Direct MCP and BigInt defaultValue, aliases, and schema-tool outputs in Code Mode", async () => {
      // Name-only inline table entry (without columns or columnCount) should not falsely flag column_count_changed
      const directNameOnlyRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: { tables: [{ name: "users" }] },
        target: "current",
      })) as {
        success: boolean;
        sections: { tables: { modified: unknown[] } };
        summary: { totalChanges: number; severity: string };
      };

      expect(directNameOnlyRes.success).toBe(true);
      expect(directNameOnlyRes.sections.tables.modified).toHaveLength(0);
      expect(directNameOnlyRes.summary.totalChanges).toBe(0);
      expect(directNameOnlyRes.summary.severity).toBe("none");

      const bigIntRes = (await codeModeTools.get("sqlite_schema_diff")?.({
        before: {
          tables: [
            {
              name: "users",
              columns: [
                {
                  name: "id",
                  type: "INTEGER",
                  nullable: false,
                  primaryKey: true,
                  defaultValue: 9007199254740993n,
                },
              ],
            },
          ],
        },
        after: {
          tables: [
            {
              name: "users",
              columns: [
                {
                  name: "id",
                  type: "INTEGER",
                  nullable: false,
                  primaryKey: true,
                  defaultValue: 9007199254740994n,
                },
              ],
            },
          ],
        },
      })) as {
        success: boolean;
        sections: {
          tables: {
            modified: { name: string; changes: { type: string; baseline?: string; target?: string }[] }[];
          };
        };
      };

      expect(bigIntRes.success).toBe(true);
      const colChange = bigIntRes.sections.tables.modified[0]?.changes[0];
      expect(colChange?.type).toBe("column_default_changed");
      expect(colChange?.baseline).toBe('"9007199254740993"');
      expect(colChange?.target).toBe('"9007199254740994"');

      // Name-only inline table entry (without columns or columnCount) in Code Mode with source/destination aliases
      const nameOnlyRes = (await codeModeTools.get("sqlite_schema_diff")?.({
        source: { tables: [{ name: "users" }] },
        destination: "current",
      })) as {
        success: boolean;
        sections: { tables: { modified: unknown[] } };
        summary: { totalChanges: number; severity: string };
      };

      expect(nameOnlyRes.success).toBe(true);
      expect(nameOnlyRes.sections.tables.modified).toHaveLength(0);
      expect(nameOnlyRes.summary.totalChanges).toBe(0);
      expect(nameOnlyRes.summary.severity).toBe("none");

      // Should accept TableInfo/IndexInfo/TriggerInfo metadata fields from schema tools in Code Mode
      const schemaToolSnapshotRes = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: {
          tables: [
            {
              name: '"users"',
              type: "table",
              strict: false,
              withoutRowid: false,
              columnCount: 3,
            },
          ],
          indexes: [
            {
              name: "idx_users_name",
              tableName: "users",
              unique: false,
              partial: false,
              columns: ["name"],
              sql: "CREATE INDEX idx_users_name ON users(name)",
            },
          ],
          triggers: [
            {
              name: "trig_users",
              tableName: "users",
              timing: "AFTER",
              event: "INSERT",
              sql: "CREATE TRIGGER trig_users AFTER INSERT ON users BEGIN SELECT 1; END",
            },
          ],
        },
        target: "current",
      })) as {
        success: boolean;
        summary: { totalChanges: number; severity: string };
      };
      expect(schemaToolSnapshotRes.success).toBe(true);
      expect(schemaToolSnapshotRes.summary.totalChanges).toBe(0);

      // Should normalize quoted and main-qualified describeTable outputs and quoted listViews outputs in Code Mode
      await adapter.executeWriteQuery('CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY)');
      await adapter.executeWriteQuery('CREATE VIEW "_quoted_view" AS SELECT 1 AS x');

      const dtQuotedDot = await tools.get("sqlite_describe_table")?.({
        table: '"dot.test"',
      });
      const diffQuotedDot = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: dtQuotedDot,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffQuotedDot.success).toBe(true);
      expect(diffQuotedDot.summary.totalChanges).toBe(0);

      const dtBracket = await tools.get("sqlite_describe_table")?.({
        table: "[users]",
      });
      const diffBracket = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: dtBracket,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffBracket.success).toBe(true);
      expect(diffBracket.summary.totalChanges).toBe(0);

      const dtMain = await tools.get("sqlite_describe_table")?.({
        table: "main.users",
      });
      const diffMain = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: dtMain,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffMain.success).toBe(true);
      expect(diffMain.summary.totalChanges).toBe(0);

      const lvQuoted = await tools.get("sqlite_list_views")?.({});
      const diffLvQuoted = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: lvQuoted,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffLvQuoted.success).toBe(true);
      expect(diffLvQuoted.summary.totalChanges).toBe(0);
    });

    it("should expose MCP JSON Schema properties and remain idempotent after SDK pre-parse", async () => {
      expect(SchemaDiffSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(SchemaDiffSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(SchemaDiffSchema.safeParse({}).success).toBe(true);
      expect(SchemaDiffValidationSchema.safeParse({}).success).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "baseline" in jsonSchema.properties &&
          "target" in jsonSchema.properties &&
          "sections" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties,
      ).toBe(true);

      const snap = (await tools.get("sqlite_schema_snapshot")?.({})) as {
        snapshot: Record<string, unknown>;
      };
      const preParsed = SchemaDiffSchema.parse({
        baseline: snap.snapshot,
        target: "current",
      });
      const res = (await tools.get("sqlite_schema_diff")?.(preParsed)) as {
        success: boolean;
        summary?: { totalChanges: number; severity: string };
      };
      expect(res.success).toBe(true);
      expect(res.summary?.totalChanges).toBe(0);
      expect(res.summary?.severity).toBe("none");

      // Direct MCP preserves shared non-circular column arrays while rejecting true cycles and defaultValue: NaN
      const sharedCols = [{ name: "id", type: "INTEGER", nullable: false, primaryKey: true }];
      const sharedRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: {
          tables: [
            { name: "t1", columns: sharedCols },
            { name: "t2", columns: sharedCols },
          ],
        },
        target: {
          tables: [
            { name: "t1", columns: sharedCols },
            { name: "t2", columns: sharedCols },
          ],
        },
      })) as { success: boolean; summary?: { totalChanges: number } };
      expect(sharedRes.success).toBe(true);
      expect(sharedRes.summary?.totalChanges).toBe(0);

      const nanRes = (await tools.get("sqlite_schema_diff")?.({
        baseline: {
          tables: [{ name: "users", columns: [{ name: "id", defaultValue: Number.NaN }] }],
        },
        target: "current",
      })) as { success: boolean; code?: string; error?: string };
      expect(nanRes.success).toBe(false);
      expect(nanRes.code).toBe("VALIDATION_ERROR");
      expect(nanRes.error ?? "").not.toMatch(/received symbol/i);
    });

    it("should reject blank snapshot object names in Code Mode", async () => {
      const blankTable = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: { tables: [{ name: "   " }] },
        target: "current",
      })) as { success: boolean; code?: string };
      expect(blankTable.success).toBe(false);
      expect(blankTable.code).toBe("VALIDATION_ERROR");

      const blankCol = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: { tables: [{ name: "users", columns: [{ name: "  " }] }] },
        target: "current",
      })) as { success: boolean; code?: string };
      expect(blankCol.success).toBe(false);
      expect(blankCol.code).toBe("VALIDATION_ERROR");

      const blankView = (await codeModeTools.get("sqlite_schema_diff")?.({
        baseline: { views: [{ name: "", sql: "CREATE VIEW v AS SELECT 1" }] },
        target: "current",
      })) as { success: boolean; code?: string };
      expect(blankView.success).toBe(false);
      expect(blankView.code).toBe("VALIDATION_ERROR");
    });
  });
});

