/**
 * Vector Delete Tool Implementation
 *
 * Delete vectors by their IDs.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
} from "./table-resolution.js";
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
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  VectorDeleteSchema,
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDeleteSchema.parse(params);

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        let resolvedTable = await resolveVectorTableTarget(adapter, input.table);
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
            if (await tryResolveAttachedSwap()) {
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

        const buildExpandedDeleteParams = (
          idsList: (string | number)[],
        ): {
          expandedIds: (string | number)[];
          unsafeIntStrings: string[];
          sqlParams: string[];
        } => {
          const expIds: (string | number)[] = [];
          const unsafeInts: string[] = [];
          const seenIds = new Set<string>();
          const seenUnsafeInts = new Set<string>();
          const minInt64 = -9223372036854775808n;
          const maxInt64 = 9223372036854775807n;
          for (const id of idsList) {
            if (typeof id === "number" && !Number.isFinite(id)) {
              throw new ValidationError(
                "ids must contain only finite numbers or strings",
                "VALIDATION_ERROR",
              );
            }
            const key = `${typeof id}:${String(id)}`;
            if (!seenIds.has(key)) {
              seenIds.add(key);
              expIds.push(id);
            }
            if (typeof id === "number") {
              const strId = String(id);
              const strKey = `string:${strId}`;
              if (!seenIds.has(strKey)) {
                seenIds.add(strKey);
                expIds.push(strId);
              }
              if (Number.isInteger(id)) {
                const floatStrId = `${String(id)}.0`;
                const floatKey = `string:${floatStrId}`;
                if (!seenIds.has(floatKey)) {
                  seenIds.add(floatKey);
                  expIds.push(floatStrId);
                }
              }
            } else if (typeof id === "string") {
              const trimmedId = id.trim();
              if (
                trimmedId !== "" &&
                !/^0[xbo]/i.test(trimmedId) &&
                Number.isFinite(Number(trimmedId))
              ) {
                const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
                const numId = Number(trimmedId);
                if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
                  const numKey = `number:${String(numId)}`;
                  if (!seenIds.has(numKey)) {
                    seenIds.add(numKey);
                    expIds.push(numId);
                  }
                  const strId = String(numId);
                  const strKey = `string:${strId}`;
                  if (!seenIds.has(strKey)) {
                    seenIds.add(strKey);
                    expIds.push(strId);
                  }
                  if (Number.isInteger(numId)) {
                    const floatStrId = `${strId}.0`;
                    const floatKey = `string:${floatStrId}`;
                    if (!seenIds.has(floatKey)) {
                      seenIds.add(floatKey);
                      expIds.push(floatStrId);
                    }
                  }
                } else {
                  try {
                    const bigVal = BigInt(trimmedId);
                    if (bigVal >= minInt64 && bigVal <= maxInt64) {
                      const canonicalInt = bigVal.toString();
                      const canonicalKey = `string:${canonicalInt}`;
                      if (!seenIds.has(canonicalKey)) {
                        seenIds.add(canonicalKey);
                        expIds.push(canonicalInt);
                      }
                      if (!seenUnsafeInts.has(canonicalInt)) {
                        seenUnsafeInts.add(canonicalInt);
                        unsafeInts.push(canonicalInt);
                      }
                    }
                  } catch {
                    // Not a valid BigInt
                  }
                }
              }
            }
          }
          return {
            expandedIds: expIds,
            unsafeIntStrings: unsafeInts,
            sqlParams:
              unsafeInts.length > 0
                ? [JSON.stringify(expIds), JSON.stringify(unsafeInts)]
                : [JSON.stringify(expIds)],
          };
        };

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
              const dbFromFirstId = findDb(firstIdRaw);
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

        await tryResolveLeadingAttachedSchemaFromIds();
        await tryResolveLeadingIdColFromIds();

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
          if ((await tryResolveAttachedSwap()) || (await tryResolveLeadingIdColFromIds())) {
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
            if (await tryResolveLeadingIdColFromIds()) {
              result = await adapter.executeWriteQuery(
                buildDeleteSql(),
                sqlParams,
              );
            }
          } catch (error: unknown) {
            if (
              (await tryResolveAttachedSwap()) ||
              (await tryResolveLeadingIdColFromIds())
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
        return formatHandlerError(error);
      }
    },
  };
}
