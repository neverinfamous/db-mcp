import { describe, it, expect, vi } from "vitest";
import {
  createDbStatTool,
  createVacuumTool,
} from "../../../../../src/adapters/sqlite/tools/virtual/analysis.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type { RequestContext } from "../../../../../src/types/index.js";

function createMockAdapter() {
  return {
    isNativeBackend: vi.fn().mockReturnValue(true),
    executeReadQuery: vi.fn().mockResolvedValue({ rows: [] }),
    executeWriteQuery: vi.fn().mockResolvedValue(undefined),
    executeQuery: vi.fn().mockResolvedValue(undefined),
    getAllowedIoRoots: vi.fn().mockReturnValue(undefined),
    getConfiguredPath: vi.fn().mockReturnValue(process.cwd() + "/db.sqlite"),
  } as unknown as SqliteAdapter;
}

const mockContext = {
  scopes: ["read", "write", "admin"],
  progressToken: "123",
  mcpServer: {
    sendProgress: vi.fn(),
  },
} as unknown as RequestContext;

describe("Analysis Tools", () => {
  describe("sqlite_dbstat fallback logic", () => {
    it("should fallback to PRAGMA page_count and estimated rows when dbstat fails", async () => {
      const adapter = createMockAdapter();
      // Throw on the first dbstat query, but succeed on fallback queries
      (adapter.executeReadQuery as any).mockImplementation(
        async (sql: string, params?: any[]) => {
          if (sql.includes("dbstat")) {
            throw new Error("dbstat not available");
          }
          if (sql.includes("PRAGMA page_count")) {
            return { rows: [{ page_count: 5 }] };
          }
          if (
            sql.includes("sqlite_master") && !sql.includes("NOT LIKE")
          ) {
            if ((params && params[0] === "missing") || sql.includes("'missing'")) return { rows: [] };
            return { rows: [{ "1": 1, name: "my_table" }] };
          }
          if (sql.includes("COUNT(*) as count")) {
            return { rows: [{ count: 1050 }] };
          }
          if (sql.includes("NOT LIKE 'sqlite_%'")) {
            return { rows: [{ cnt: 3 }] };
          }
          return { rows: [] };
        },
      );

      const tool = createDbStatTool(adapter);

      // Test fallback for specific table
      const resultTable = (await tool.handler(
        { table: "my_table", limit: 10 },
        mockContext,
      )) as any;
      expect(resultTable.success).toBe(true);
      expect(resultTable.table).toBe("my_table");
      expect(resultTable.rowCount).toBe(1050);
      expect(resultTable.estimatedPages).toBe(11); // 1050 / 100 ceil
      expect(resultTable.totalDatabasePages).toBe(5);

      // Test fallback for missing table returns structured error
      const missingRes = (await tool.handler(
        { table: "missing", limit: 10 },
        mockContext,
      )) as {
        success: boolean;
        code?: string;
        error?: string;
        details?: { resourceName?: string };
      };
      expect(missingRes.success).toBe(false);
      expect(missingRes.code).toBe("TABLE_NOT_FOUND");
      expect(missingRes.error).toContain("Table 'missing' not found");
      expect(missingRes.details?.resourceName).toBe("missing");

      // Test fallback without specific table
      const resultGeneral = (await tool.handler(
        { limit: 10 },
        mockContext,
      )) as any;
      expect(resultGeneral.success).toBe(true);
      expect(resultGeneral.pageCount).toBe(5);
      expect(resultGeneral.tableCount).toBe(3);
    });
  });

  describe("sqlite_vacuum", () => {
    it("should execute vacuum successfully", async () => {
      const adapter = createMockAdapter();
      const tool = createVacuumTool(adapter);

      const result = (await tool.handler({}, mockContext)) as any;
      expect(result.success).toBe(true);
      expect(result.durationMs).toBeDefined();
    });



    it("should handle vacuum errors", async () => {
      const adapter = createMockAdapter();
      (adapter.executeWriteQuery as any).mockRejectedValue(
        new Error("Vacuum failed"),
      );
      (adapter.executeQuery as any).mockRejectedValue(
        new Error("Vacuum failed"),
      );
      const tool = createVacuumTool(adapter);

      const result = (await tool.handler({}, mockContext)) as any;
      expect(result.success).toBe(false);
      expect(result.error).toContain("Vacuum failed");
    });

    it("should reject null bytes in schema name and quoted temp schema", async () => {
      const adapter = createMockAdapter();
      const tool = createVacuumTool(adapter);

      const nullRes = (await tool.handler({ schema: "main\x00evil" }, mockContext)) as any;
      expect(nullRes.success).toBe(false);
      expect(nullRes.code).toBe("INVALID_IDENTIFIER");

      const tempRes = (await tool.handler({ schema: '"temp"' }, mockContext)) as {
        success: boolean;
        code?: string;
        error?: string;
      };
      expect(tempRes.success).toBe(false);
      expect(tempRes.code).toBe("VALIDATION_ERROR");
      expect(tempRes.error).toContain("Cannot vacuum the temp database");

      const emptyQuotedRes = (await tool.handler(
        { schema: '""' },
        mockContext,
      )) as {
        success: boolean;
        code?: string;
      };
      expect(emptyQuotedRes.success).toBe(false);
      expect(emptyQuotedRes.code).toBe("INVALID_IDENTIFIER");

      const quotedMainRes = (await tool.handler(
        { database: '"main"', analyze: false },
        mockContext,
      )) as {
        success: boolean;
        message?: string;
      };
      expect(quotedMainRes.success).toBe(true);
      expect(adapter.executeWriteQuery).toHaveBeenCalledWith('VACUUM "main"');

      vi.mocked(adapter.executeWriteQuery).mockRejectedValueOnce(
        new Error('Write query failed: unknown database "missing_db"'),
      );
      const missingDbRes = (await tool.handler(
        { schema: '"missing_db"' },
        mockContext,
      )) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(missingDbRes.success).toBe(false);
      expect(missingDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(missingDbRes.details?.resourceName).toBe("missing_db");

      const dotBoundedRes = (await tool.handler(
        { schema: "main." },
        mockContext,
      )) as {
        success: boolean;
        code?: string;
      };
      expect(dotBoundedRes.success).toBe(false);
      expect(dotBoundedRes.code).toBe("INVALID_IDENTIFIER");

      const blankAliasRes = (await tool.handler(
        { schema: "main", db: "", database: "   ", analyze: false },
        mockContext,
      )) as {
        success: boolean;
      };
      expect(blankAliasRes.success).toBe(true);
    });

    it("should reject vacuum when context.readonly is true without executing writes", async () => {
      const adapter = createMockAdapter();
      const tool = createVacuumTool(adapter);

      const res = await tool.handler({}, { ...mockContext, readonly: true });
      expect(res).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
        category: "permission",
        recoverable: false,
      });
      expect(adapter.executeWriteQuery).not.toHaveBeenCalled();
      expect(adapter.executeQuery).not.toHaveBeenCalled();
    });
  });
});

