import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { SchemaDiffSchema } from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Introspection Tools - Schema Diff", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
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

    it("should support parameter aliases, optional columnCount on inline snapshots, and trimmed column types", async () => {
      const res = (await tools.get("sqlite_schema_diff")?.({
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

    it("should normalize case/whitespace on 'current', parse JSON snapshot strings, and infer sections from partial snapshots", async () => {
      const partialSnap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables"],
      })) as { snapshot: Record<string, unknown> };

      const res = (await tools.get("sqlite_schema_diff")?.({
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

      const lightweightRes = (await tools.get("sqlite_schema_diff")?.({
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

    it("should handle BigInt defaultValue, name-only table snapshots, and before/after/destination aliases", async () => {
      const bigIntRes = (await tools.get("sqlite_schema_diff")?.({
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

      // Name-only inline table entry (without columns or columnCount) should not falsely flag column_count_changed
      const nameOnlyRes = (await tools.get("sqlite_schema_diff")?.({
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

      // Should accept TableInfo/IndexInfo/TriggerInfo metadata fields from schema tools while rejecting unknown keys
      const schemaToolSnapshotRes = (await tools.get("sqlite_schema_diff")?.({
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

      // Should normalize quoted and main-qualified describeTable outputs and quoted listViews outputs
      await adapter.executeWriteQuery('CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY)');
      await adapter.executeWriteQuery('CREATE VIEW "_quoted_view" AS SELECT 1 AS x');

      const dtQuotedDot = await tools.get("sqlite_describe_table")?.({
        table: '"dot.test"',
      });
      const diffQuotedDot = (await tools.get("sqlite_schema_diff")?.({
        baseline: dtQuotedDot,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffQuotedDot.success).toBe(true);
      expect(diffQuotedDot.summary.totalChanges).toBe(0);

      const dtBracket = await tools.get("sqlite_describe_table")?.({
        table: "[users]",
      });
      const diffBracket = (await tools.get("sqlite_schema_diff")?.({
        baseline: dtBracket,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffBracket.success).toBe(true);
      expect(diffBracket.summary.totalChanges).toBe(0);

      const dtMain = await tools.get("sqlite_describe_table")?.({
        table: "main.users",
      });
      const diffMain = (await tools.get("sqlite_schema_diff")?.({
        baseline: dtMain,
        target: "current",
      })) as { success: boolean; summary: { totalChanges: number } };
      expect(diffMain.success).toBe(true);
      expect(diffMain.summary.totalChanges).toBe(0);

      const lvQuoted = await tools.get("sqlite_list_views")?.({});
      const diffLvQuoted = (await tools.get("sqlite_schema_diff")?.({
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
      expect(jsonSchema.required).toEqual(["baseline", "target"]);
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
    });
  });
});

