/**
 * Migration Risks Tool
 *
 * Analyze DDL statements for SQLite-specific migration risks.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationRisksCodeModeValidationSchema,
  MigrationRisksOutputSchema,
  MigrationRisksSchema,
  MigrationRisksValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { mapStrictAliases } from "../graph/helpers.js";
import { splitSqlStatements } from "./risks-sql-parser.js";
import {
  evaluateStatementPartRisks,
  type Risk,
  type RiskLevel,
  type RiskBatchState,
} from "./risks-evaluator.js";

function truncateStatementSurrogateSafe(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  let end = maxLen;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return `${str.slice(0, end)}...`;
}

function normalizeToStatementArray(
  val: string | string[] | undefined,
): string[] {
  if (val === undefined) return [];
  return typeof val === "string" ? [val] : val;
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createMigrationRisksTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_risks",
    description:
      "Analyze DDL statements for SQLite-specific migration risks. Detects ALTER TABLE limitations, large table operations, column type changes, destructive operations, and FTS5 rebuild requirements.",
    group: "introspection",
    inputSchema: MigrationRisksSchema,
    outputSchema: MigrationRisksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Migration Risks"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/JSON-array coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? MigrationRisksCodeModeValidationSchema.parse(
              isMappableIntrospectionContainer(rawParams)
                ? mapStrictAliases(rawParams, {
                    query: "sql",
                    queries: "statements",
                    ddl: "statements",
                  })
                : rawParams,
            )
          : MigrationRisksValidationSchema.parse(params);

        const statementsFromPrimary = normalizeToStatementArray(
          input.statements,
        );
        const statementsFromSingle = normalizeToStatementArray(input.statement);
        const statementsFromSql = normalizeToStatementArray(input.sql);
        const statementsToAnalyze =
          statementsFromPrimary.length > 0
            ? statementsFromPrimary
            : statementsFromSingle.length > 0
              ? statementsFromSingle
              : statementsFromSql;

        const risks: Risk[] = [];
        const riskOrder: Record<RiskLevel, number> = {
          low: 0,
          medium: 1,
          high: 2,
          critical: 3,
        };
        let highestRisk: RiskLevel = "low";

        // Get existing table info for context
        // Ensure schema manager is initialized or fallback
        const sm: unknown =
          "schemaManager" in adapter
            ? (Reflect.get(adapter, "schemaManager") as unknown)
            : undefined;
        let tableNames: string[];

        const isSmObj = typeof sm === "object" && sm !== null;
        const getRawFn = isSmObj
          ? (Reflect.get(sm, "getRawTableNames") as unknown)
          : undefined;

        if (isSmObj && typeof getRawFn === "function") {
          tableNames = await (getRawFn as () => Promise<string[]>).call(sm);
        } else {
          const tablesResult = await adapter.executeReadQuery(
            `SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
          );
          tableNames = (tablesResult.rows ?? []).map((r) =>
            rowString(r, "name"),
          );
        }

        const existingTables = new Set(
          tableNames.map((name) => name.toLowerCase()),
        );
        const createdInBatch = new Set<string>();
        const tempCreatedInBatch = new Set<string>();

        // Pre-compute FK dependencies to avoid N+1 queries (explicitly targeting main schema
        // so TEMP tables with matching names cannot shadow foreign key lists)
        const dependentMap = new Map<string, Set<string>>();
        try {
          const fkResult = await adapter.executeReadQuery(
            `WITH user_tables AS (
               SELECT name FROM main.sqlite_master 
               WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
             )
             SELECT t.name as dependent_table, f."table" as referenced_table
             FROM user_tables t
             JOIN pragma_foreign_key_list(t.name, 'main') f`,
          );
          for (const row of fkResult.rows ?? []) {
            const dependentTable = rowString(row, "dependent_table");
            const referencedTable = rowString(
              row,
              "referenced_table",
            ).toLowerCase();
            if (dependentTable.toLowerCase() === referencedTable) continue;
            if (!dependentMap.has(referencedTable)) {
              dependentMap.set(referencedTable, new Set());
            }
            const set = dependentMap.get(referencedTable);
            if (set) {
              set.add(dependentTable);
            }
          }
        } catch {
          // Fallback for backends that do not support pragma_foreign_key_list table-valued function
          for (const t of tableNames) {
            try {
              const fkRes = await adapter.executeReadQuery(
                `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(t)})`,
              );
              for (const row of fkRes.rows ?? []) {
                const referencedTable = rowString(row, "table").toLowerCase();
                if (t.toLowerCase() === referencedTable) continue;
                if (!dependentMap.has(referencedTable)) {
                  dependentMap.set(referencedTable, new Set());
                }
                const set = dependentMap.get(referencedTable);
                if (set) {
                  set.add(t);
                }
              }
            } catch {
              // ignore individual table errors
            }
          }
        }

        const batchState: RiskBatchState = {
          existingTables,
          createdInBatch,
          tempCreatedInBatch,
          dependentMap,
        };

        let totalParsedStatements = 0;

        for (let i = 0; i < statementsToAnalyze.length; i++) {
          const rawStmt = statementsToAnalyze[i];
          if (rawStmt === undefined || rawStmt.length === 0) continue;

          // Remove SQL comments (single-line and multi-line) from the beginning
          // so that validKeywords check doesn't fail on commented statements.
          const cleanedStmt = rawStmt
            .replace(/^(--[^\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/|\s)+/g, "")
            .trim();
          if (cleanedStmt.length === 0) continue; // Skip if it was only comments/whitespace

          // Split statements using quote-aware splitter to handle multiple statements in a single string
          const parts = splitSqlStatements(cleanedStmt);
          totalParsedStatements += parts.length;

          for (const stmtPart of parts) {
            // Strip any leading comments from each statement part
            const cleanedPart = stmtPart
              .replace(/^(--[^\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/|\s)+/g, "")
              .trim();
            if (cleanedPart.length === 0) {
              totalParsedStatements--; // Decrement if we skip this part
              continue;
            }

            const addRisk = (
              riskLevel: RiskLevel,
              category: string,
              description: string,
              mitigation?: string,
            ): void => {
              risks.push({
                statement: truncateStatementSurrogateSafe(cleanedPart, 100),
                statementIndex: i, // keep original array index
                riskLevel,
                category,
                description,
                ...(mitigation !== undefined ? { mitigation } : {}),
              });
              if (riskOrder[riskLevel] > riskOrder[highestRisk]) {
                highestRisk = riskLevel;
              }
            };

            evaluateStatementPartRisks(cleanedPart, batchState, addRisk);
          }
        }

        return {
          success: true,
          risks,
          summary: {
            totalStatements: totalParsedStatements,
            totalRisks: risks.length,
            highestRisk,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
