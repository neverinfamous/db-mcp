import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - Constraints", () => {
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
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_list_constraints", () => {
    it("should require table name", async () => {
      const res = (await tools.get("sqlite_list_constraints")?.({})) as {
        success: boolean;
      };
      expect(res.success).toBe(false);
    });

    it("should handle nonexistent table", async () => {
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "nonexistent",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("does not exist");
    });

    it("should list primary key constraints", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_pk (id INTEGER, name TEXT, PRIMARY KEY(id, name))",
      );
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_pk",
      })) as { success: boolean; primaryKey: string[] };
      expect(res.success).toBe(true);
      expect(res.primaryKey).toEqual(["id", "name"]);
    });

    it("should list foreign key constraints", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE parent (id INTEGER PRIMARY KEY)",
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE child (
          id INTEGER PRIMARY KEY,
          parent_id INTEGER,
          FOREIGN KEY (parent_id) REFERENCES parent(id) ON DELETE CASCADE ON UPDATE RESTRICT
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "child",
      })) as { success: boolean; foreignKeys: any[] };
      expect(res.success).toBe(true);
      expect(res.foreignKeys).toHaveLength(1);
      expect(res.foreignKeys[0]).toMatchObject({
        table: "parent",
        columns: ["parent_id"],
        referencedColumns: ["id"],
        onDelete: "CASCADE",
        onUpdate: "RESTRICT",
      });
    });

    it("should group composite foreign keys into a single entry", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cparent (a INTEGER, b INTEGER, PRIMARY KEY (a, b))",
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE cchild (
          id INTEGER PRIMARY KEY,
          pa INTEGER,
          pb INTEGER,
          solo INTEGER REFERENCES cparent,
          FOREIGN KEY (pa, pb) REFERENCES cparent(a, b) ON DELETE CASCADE
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "cchild",
      })) as {
        success: boolean;
        foreignKeys: {
          columns: string[];
          referencedColumns: (string | null)[];
          onDelete: string;
        }[];
      };
      expect(res.success).toBe(true);
      expect(res.foreignKeys).toHaveLength(2);
      const composite = res.foreignKeys.find((fk) => fk.columns.length === 2);
      expect(composite).toMatchObject({
        columns: ["pa", "pb"],
        referencedColumns: ["a", "b"],
        onDelete: "CASCADE",
      });
      const solo = res.foreignKeys.find((fk) => fk.columns[0] === "solo");
      expect(solo?.referencedColumns).toEqual([null]);
    });

    it("should flag partial unique indexes and expose index origin without duplicate payloads", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_origin (id INTEGER PRIMARY KEY, code TEXT, email TEXT UNIQUE, active INTEGER)",
      );
      await adapter.executeWriteQuery(
        "CREATE UNIQUE INDEX idx_code_active ON test_origin(code) WHERE active = 1",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE test_text_pk (k TEXT PRIMARY KEY)",
      );
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_origin",
      })) as Record<string, unknown> & {
        uniqueIndexes: {
          name: string;
          columns: string[];
          origin: string;
          partial: boolean;
        }[];
      };
      expect(res["uniqueConstraints"]).toBeUndefined();
      const partialIdx = res.uniqueIndexes.find((i) => i.name === "idx_code_active");
      expect(partialIdx).toMatchObject({ origin: "c", partial: true, columns: ["code"] });
      const emailIdx = res.uniqueIndexes.find((i) => i.columns[0] === "email");
      expect(emailIdx).toMatchObject({ origin: "u", partial: false });

      const pkRes = (await tools.get("sqlite_list_constraints")?.({
        table: "test_text_pk",
      })) as { uniqueIndexes: { origin: string; partial: boolean }[] };
      expect(pkRes.uniqueIndexes).toEqual([
        expect.objectContaining({ origin: "pk", partial: false }),
      ]);
    });

    it("should list unique index constraints", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_uniq (id INTEGER, email TEXT UNIQUE, username TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE UNIQUE INDEX idx_username ON test_uniq(username)",
      );

      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_uniq",
      })) as { success: boolean; uniqueIndexes: any[] };
      expect(res.success).toBe(true);

      // Should have 2 unique indexes: one for email (auto-generated), one for username
      expect(res.uniqueIndexes.length).toBeGreaterThanOrEqual(2);

      const cols = res.uniqueIndexes.map((idx) => idx.columns.join(","));
      expect(cols).toContain("email");
      expect(cols).toContain("username");
    });

    it("should parse CHECK constraints", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE test_check (
          id INTEGER,
          age INTEGER CHECK (age >= 18),
          status TEXT,
          CHECK (status IN ('active', 'inactive'))
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_check",
      })) as { success: boolean; checkConstraints: string[] };
      expect(res.success).toBe(true);

      // Output could format them slightly differently, but should contain the inner texts
      expect(res.checkConstraints).toHaveLength(2);
      expect(res.checkConstraints).toContain("age >= 18");
      expect(res.checkConstraints).toContain(
        "status IN ('active', 'inactive')",
      );
    });

    it("should parse nested parenthesis in CHECK constraints", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE test_check_nested (
          val INTEGER CHECK ((val > 0) AND (val < 10))
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_check_nested",
      })) as { success: boolean; checkConstraints: string[] };
      expect(res.success).toBe(true);
      expect(res.checkConstraints).toContain("(val > 0) AND (val < 10)");
    });

    it("should ignore CHECK keywords inside comments and string literals", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE test_check_comments (
          id INTEGER PRIMARY KEY,
          -- CHECK (id > 100)
          /* CHECK (id < 0) */
          note TEXT DEFAULT 'CHECK (fake > 0)' CHECK (length(note) > 0)
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        name: "test_check_comments",
      })) as { success: boolean; checkConstraints: string[] };
      expect(res.success).toBe(true);
      expect(res.checkConstraints).toEqual(["length(note) > 0"]);
    });

    it("should validate invalid table identifiers and nonexistent schemas cleanly", async () => {
      for (const invalid of ["", "   ", '""', ".", "main.", "bad\x00tbl"]) {
        const res = (await tools.get("sqlite_list_constraints")?.({
          table: invalid,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }

      const missingSchema = (await tools.get("sqlite_list_constraints")?.({
        table: "nonexistent_schema.some_table",
      })) as {
        success: boolean;
        code: string;
        details?: { resourceName?: string };
      };
      expect(missingSchema.success).toBe(false);
      expect(missingSchema.code).toBe("DATABASE_NOT_FOUND");
      expect(missingSchema.details?.resourceName).toBe(
        "nonexistent_schema",
      );
    });

    it("should resolve unquoted dotted and leading-dot table names and views", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.constraints" (id INTEGER PRIMARY KEY, val INTEGER CHECK (val > 0))',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_constraints" (id INTEGER PRIMARY KEY)',
      );
      await adapter.executeWriteQuery(
        'CREATE VIEW v_constraints AS SELECT id FROM ".lead_constraints"',
      );

      const dotRes = (await tools.get("sqlite_list_constraints")?.({
        table: "dot.constraints",
      })) as {
        success: boolean;
        primaryKey: string[];
        checkConstraints: string[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.primaryKey).toEqual(["id"]);
      expect(dotRes.checkConstraints).toEqual(["val > 0"]);

      const leadRes = (await tools.get("sqlite_list_constraints")?.({
        table: ".lead_constraints",
      })) as { success: boolean; primaryKey: string[] };
      expect(leadRes.success).toBe(true);
      expect(leadRes.primaryKey).toEqual(["id"]);

      const viewRes = (await tools.get("sqlite_list_constraints")?.({
        table: "v_constraints",
      })) as { success: boolean; primaryKey: string[] };
      expect(viewRes.success).toBe(true);
      expect(viewRes.primaryKey).toEqual([]);
    });

    it("should parse CHECK constraints containing bracket-quoted identifiers without false ]] escaping", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE test_bracket_check (
          [col] TEXT,
          [b] INTEGER,
          CHECK ([col] != ']'),
          CHECK ([b] > 0)
        )
      `);
      const res = (await tools.get("sqlite_list_constraints")?.({
        table: "test_bracket_check",
      })) as { success: boolean; checkConstraints: string[] };
      expect(res.success).toBe(true);
      expect(res.checkConstraints).toEqual(["[col] != ']'", "[b] > 0"]);
    });

    it("should support explicit schema parameter and aliases for temp vs main disambiguation", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_c (id INTEGER PRIMARY KEY, main_val INTEGER CHECK (main_val > 0))",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_c (temp_id INTEGER PRIMARY KEY, temp_val INTEGER CHECK (temp_val < 0))",
      );

      const mainRes = (await tools.get("sqlite_list_constraints")?.({
        table: "shadow_c",
        schema: "main",
      })) as {
        success: boolean;
        primaryKey: string[];
        checkConstraints: string[];
      };
      expect(mainRes.success).toBe(true);
      expect(mainRes.primaryKey).toEqual(["id"]);
      expect(mainRes.checkConstraints).toEqual(["main_val > 0"]);

      const tempRes = (await tools.get("sqlite_list_constraints")?.({
        tableName: "shadow_c",
        database: "temp",
      })) as {
        success: boolean;
        primaryKey: string[];
        checkConstraints: string[];
      };
      expect(tempRes.success).toBe(true);
      expect(tempRes.primaryKey).toEqual(["temp_id"]);
      expect(tempRes.checkConstraints).toEqual(["temp_val < 0"]);

      const conflictRes = (await tools.get("sqlite_list_constraints")?.({
        table: "temp.shadow_c",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(conflictRes.success).toBe(false);
      expect(conflictRes.code).toBe("VALIDATION_ERROR");

      const missingDbRes = (await tools.get("sqlite_list_constraints")?.({
        table: "shadow_c",
        schema: "nonexistent_db",
      })) as { success: boolean; code: string };
      expect(missingDbRes.success).toBe(false);
      expect(missingDbRes.code).toBe("DATABASE_NOT_FOUND");
    });

    it("should gate Map, Set, Array tuples, 1-element field wrappers, snake_case aliases, and swapped schema/table behind isCodeMode", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE unwrap_c (id INTEGER PRIMARY KEY, val INTEGER CHECK (val > 0))",
      );

      const codeModePayloads = [
        new Map<string, unknown>([
          ["target", ["unwrap_c"]],
          ["schema", new Set(["main"])],
        ]),
        new Set(["main", "unwrap_c"]),
        ["unwrap_c", "main"],
        { table: ["unwrap_c"], tableName: "   ", name: "" },
        { table: "", table_name: "unwrap_c" },
        { table: "main", schema: "unwrap_c" },
      ];

      for (const payload of codeModePayloads) {
        const directRes = (await tools.get("sqlite_list_constraints")?.(
          payload,
        )) as {
          success: boolean;
          code?: string;
        };
        expect(directRes.success).toBe(false);
        expect(["VALIDATION_ERROR", "DATABASE_NOT_FOUND"]).toContain(
          directRes.code,
        );
      }

      const lcDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_list_constraints");
      const cmCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never;

      for (const payload of codeModePayloads) {
        const res = (await lcDef?.handler(payload, cmCtx)) as {
          success: boolean;
          primaryKey: string[];
          checkConstraints: string[];
        };
        expect(res.success).toBe(true);
        expect(res.primaryKey).toEqual(["id"]);
        expect(res.checkConstraints).toEqual(["val > 0"]);
      }
    });
  });
});
