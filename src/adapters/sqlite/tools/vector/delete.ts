/**
 * Vector Delete Tool Implementation
 *
 * Delete vectors by their IDs.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorDatabaseNotFound,
} from "./table-resolution.js";
import { buildExpandedDeleteParams } from "./delete-helpers.js";
import { tryResolveSwappedAttachedStoreTarget } from "./store-resolution.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_DELETE_ALIASES,
  VectorDeleteSchema,
  VectorDeleteValidationSchema,
  VectorDeleteDirectValidationSchema,
  VectorDeleteOutputSchema,
} from "../../schemas/vector.js";

/**
 * Delete vectors by ID
 */
export function createVectorDeleteTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_delete",
    description: "Delete vectors by their IDs.",
    group: "vector",
    inputSchema: VectorDeleteSchema,
    outputSchema: VectorDeleteOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Delete Vectors"),
    handler: async (params: unknown, context: RequestContext) => {
      let explicitSchema: string | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        explicitSchema = isCodeMode
          ? extractExplicitVectorSchema(
              params,
              (p) => unwrapVectorTupleOrMapParams(p, "delete", "table"),
              VECTOR_DELETE_ALIASES,
              true,
            )
          : extractDirectExplicitVectorSchema(params);
        const input = (
          isCodeMode
            ? VectorDeleteValidationSchema
            : VectorDeleteDirectValidationSchema
        ).parse(params);

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);

        const tryResolveAttachedSwap = async (): Promise<boolean> => {
          const swapped = await tryResolveSwappedAttachedStoreTarget(
            adapter,
            resolvedTable,
            rawIdCol,
            "vector",
            false,
          );
          if (!swapped) return false;
          resolvedTable = swapped.resolvedTable;
          table = resolvedTable.safeTable;
          idColumn = swapped.idColumn;
          rawIdCol = swapped.rawIdCol;
          return true;
        };

        const verifyIdColumnExists = async (): Promise<void> => {
          const schemaPrefix = resolvedTable.schema
            ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
            : "";
          const pragma = await adapter.executeReadQuery(
            `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
          );
          if (
            pragma.rows &&
            pragma.rows.length > 0 &&
            pragma.rows[0]?.["name"] !== undefined
          ) {
            const cols = pragma.rows.map((r) => String(r["name"]));
            if (!cols.some((c) => c.toLowerCase() === rawIdCol.toLowerCase())) {
              if (["rowid", "_rowid_", "oid"].includes(rawIdCol.toLowerCase())) {
                try {
                  await adapter.executeReadQuery(
                    `SELECT rowid FROM ${table} LIMIT 0`,
                  );
                  return;
                } catch {
                  throw new ResourceNotFoundError(
                    `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                    "COLUMN_NOT_FOUND",
                    { resourceType: "column", resourceName: rawIdCol },
                  );
                }
              }
              throw new ResourceNotFoundError(
                `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
                "COLUMN_NOT_FOUND",
                { resourceType: "column", resourceName: rawIdCol },
              );
            }
          }
        };

        if (input.ids.length === 0) {
          try {
            const checkSql = `SELECT ${idColumn} FROM ${table} LIMIT 0`;
            await adapter.executeReadQuery(checkSql, []);
            await verifyIdColumnExists();
          } catch (error: unknown) {
            if (isCodeMode && (await tryResolveAttachedSwap())) {
              const checkSql = `SELECT ${idColumn} FROM ${table} LIMIT 0`;
              await adapter.executeReadQuery(checkSql, []);
              await verifyIdColumnExists();
            } else {
              throw error;
            }
          }
          return {
            success: true,
            deleted: 0,
          };
        }

        let activeIds = input.ids;
        let { expandedIds, unsafeIntStrings, sqlParams } =
          buildExpandedDeleteParams(activeIds);

        let resolvedSchemaFromIds = false;
        const tryResolveLeadingAttachedSchemaFromIds =
          async (): Promise<boolean> => {
            if (
              resolvedSchemaFromIds ||
              resolvedTable.schema !== undefined ||
              rawIdCol.toLowerCase() !== "id" ||
              activeIds.length < 2 ||
              typeof activeIds[0] !== "string"
            ) {
              return false;
            }
            const firstIdRaw = unquoteIdentifier(activeIds[0].trim()).trim();
            if (firstIdRaw === "") return false;
            try {
              const dbList = await adapter.executeReadQuery(
                "PRAGMA database_list",
              );
              const dbNames = (dbList.rows ?? [])
                .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
                .filter(Boolean);
              const findDb = (name: string): string | undefined =>
                dbNames.find((n) => n.toLowerCase() === name.toLowerCase());

              const dbFromTable = findDb(resolvedTable.table);
              const dbFromFirstId =
                firstIdRaw.toLowerCase() !== "main" &&
                firstIdRaw.toLowerCase() !== "temp"
                  ? findDb(firstIdRaw)
                  : undefined;
              let targetSchema: string | undefined;
              let targetTable: string | undefined;
              if (dbFromTable !== undefined) {
                const check = await adapter.executeReadQuery(
                  `PRAGMA ${quoteSingleIdentifier(dbFromTable)}.table_xinfo(${quoteSingleIdentifier(firstIdRaw)})`,
                );
                if (check.rows && check.rows.length > 0) {
                  targetSchema = dbFromTable;
                  targetTable = firstIdRaw;
                }
              }
              if (targetSchema === undefined && dbFromFirstId !== undefined) {
                const check = await adapter.executeReadQuery(
                  `PRAGMA ${quoteSingleIdentifier(dbFromFirstId)}.table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
                );
                if (check.rows && check.rows.length > 0) {
                  targetSchema = dbFromFirstId;
                  targetTable = resolvedTable.table;
                }
              }
              if (targetSchema === undefined || targetTable === undefined) {
                return false;
              }
              resolvedSchemaFromIds = true;
              resolvedTable = {
                safeTable: `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(targetTable)}`,
                schema: targetSchema,
                table: targetTable,
              };
              table = resolvedTable.safeTable;
              activeIds = activeIds.slice(1);
              const rebuilt = buildExpandedDeleteParams(activeIds);
              expandedIds = rebuilt.expandedIds;
              unsafeIntStrings = rebuilt.unsafeIntStrings;
              sqlParams = rebuilt.sqlParams;
              return true;
            } catch {
              return false;
            }
          };

        let resolvedIdColFromIds = false;
        const tryResolveLeadingIdColFromIds = async (): Promise<boolean> => {
          if (
            resolvedIdColFromIds ||
            rawIdCol.toLowerCase() !== "id" ||
            activeIds.length < 2
          ) {
            return false;
          }
          const firstElem = activeIds[0];
          const lastElem = activeIds[activeIds.length - 1];
          const isNonNumericStr = (v: unknown): v is string =>
            typeof v === "string" &&
            v.trim() !== "" &&
            !Number.isFinite(Number(v.trim()));
          if (
            !isNonNumericStr(firstElem) &&
            !(activeIds.length === 2 && isNonNumericStr(lastElem))
          ) {
            return false;
          }
          try {
            const schemaPrefix = resolvedTable.schema
              ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
              : "";
            const pragma = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
            );
            if (!pragma.rows || pragma.rows.length === 0) return false;
            const cols = pragma.rows
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
            const matchCandidateCol = async (
              candidateInput: string,
            ): Promise<{ quoted: string; raw: string } | null> => {
              const trimmed = candidateInput.trim();
              if (trimmed === "") return null;
              try {
                const quotedCandidate = await resolveVectorColumn(
                  adapter,
                  resolvedTable,
                  trimmed,
                );
                const rawCandidate = unquoteIdentifier(quotedCandidate);
                const rawCandidateLower = rawCandidate.toLowerCase();
                if (
                  rawCandidateLower === "id" ||
                  rawCandidateLower === "vector" ||
                  rawCandidateLower === "dimensions"
                ) {
                  return null;
                }
                const colExists =
                  cols.some((c) => c.toLowerCase() === rawCandidateLower) ||
                  ["rowid", "_rowid_", "oid"].includes(rawCandidateLower);
                if (!colExists) return null;
                return { quoted: quotedCandidate, raw: rawCandidate };
              } catch {
                return null;
              }
            };

            if (isNonNumericStr(firstElem)) {
              const matchedFirst = await matchCandidateCol(firstElem);
              if (matchedFirst) {
                resolvedIdColFromIds = true;
                idColumn = matchedFirst.quoted;
                rawIdCol = matchedFirst.raw;
                activeIds = activeIds.slice(1);
                const rebuilt = buildExpandedDeleteParams(activeIds);
                expandedIds = rebuilt.expandedIds;
                unsafeIntStrings = rebuilt.unsafeIntStrings;
                sqlParams = rebuilt.sqlParams;
                return true;
              }
            }

            if (activeIds.length === 2 && isNonNumericStr(lastElem)) {
              const matchedLast = await matchCandidateCol(lastElem);
              if (matchedLast) {
                resolvedIdColFromIds = true;
                idColumn = matchedLast.quoted;
                rawIdCol = matchedLast.raw;
                activeIds = activeIds.slice(0, 1);
                const rebuilt = buildExpandedDeleteParams(activeIds);
                expandedIds = rebuilt.expandedIds;
                unsafeIntStrings = rebuilt.unsafeIntStrings;
                sqlParams = rebuilt.sqlParams;
                return true;
              }
            }

            return false;
          } catch {
            return false;
          }
        };

        // [INVARIANT] Only run Code Mode positional schema-in-ids / idColumn-in-ids
        // heuristics when invoked via Code Mode; direct MCP calls pass explicit named
        // `ids` where elements like `"main"` or `"tag"` must be matched literally first.
        if (isCodeMode) {
          await tryResolveLeadingAttachedSchemaFromIds();
        }

        // Parameterized to prevent SQL injection, using json_each to bypass variables limit
        const buildDeleteSql = (): string =>
          unsafeIntStrings.length > 0
            ? `DELETE FROM ${table} WHERE ${idColumn} IN (SELECT value FROM json_each(?) UNION ALL SELECT CAST(value AS INTEGER) FROM json_each(?))`
            : `DELETE FROM ${table} WHERE ${idColumn} IN (SELECT value FROM json_each(?))`;
        let result;
        try {
          if (
            expandedIds.some(
              (v) =>
                typeof v === "string" &&
                v.toLowerCase() === rawIdCol.toLowerCase(),
            )
          ) {
            await verifyIdColumnExists();
          }
          result = await adapter.executeWriteQuery(buildDeleteSql(), sqlParams);
        } catch (error: unknown) {
          if (
            isCodeMode &&
            ((await tryResolveAttachedSwap()) ||
              (await tryResolveLeadingIdColFromIds()))
          ) {
            if (
              expandedIds.some(
                (v) =>
                  typeof v === "string" &&
                  v.toLowerCase() === rawIdCol.toLowerCase(),
              )
            ) {
              await verifyIdColumnExists();
            }
            result = await adapter.executeWriteQuery(buildDeleteSql(), sqlParams);
          } else {
            throw error;
          }
        }
        if (result.rowsAffected === 0) {
          try {
            await verifyIdColumnExists();
            if (isCodeMode && (await tryResolveLeadingIdColFromIds())) {
              result = await adapter.executeWriteQuery(
                buildDeleteSql(),
                sqlParams,
              );
            }
          } catch (error: unknown) {
            if (
              isCodeMode &&
              ((await tryResolveAttachedSwap()) ||
                (await tryResolveLeadingIdColFromIds()))
            ) {
              await verifyIdColumnExists();
              result = await adapter.executeWriteQuery(
                buildDeleteSql(),
                sqlParams,
              );
              if (result.rowsAffected === 0) {
                await verifyIdColumnExists();
              }
            } else {
              throw error;
            }
          }
        }

        return {
          success: true,
          deleted: result.rowsAffected,
        };
      } catch (error: unknown) {
        return await resolveVectorDatabaseNotFound(
          adapter,
          explicitSchema,
          error,
        );
      }
    },
  };
}
