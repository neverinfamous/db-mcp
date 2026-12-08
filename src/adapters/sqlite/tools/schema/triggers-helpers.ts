/**
 * Trigger Parsing and Validation Helpers
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { CreateTriggerInput } from "../../schemas/schema.js";
import { parseTableReference, unquoteIdentifier, quoteSingleIdentifier } from "../../../../utils/index.js";
import { ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  getDatabaseSchemas,
  isSpatialiteSystemTrigger,
  resolveExplicitSchema,
  resolveScopedTableRef,
} from "./system-filters.js";
import { rowString } from "../../../../utils/row-accessors.js";

const TRIGGER_IDENT_TOKEN = `(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|\`(?:[^\`]|\`\`)*\`|\\[(?:[^\\]]|\\]\\])*\\]|[^\\s."'\\\`[\\].]+)`;
const TRIGGER_TIMING_EVENT_REGEX = new RegExp(
  `CREATE\\s+(?:TEMP\\s+|TEMPORARY\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${TRIGGER_IDENT_TOKEN}(?:\\s*\\.\\s*${TRIGGER_IDENT_TOKEN})?\\s*(BEFORE|AFTER|INSTEAD\\s+OF)?\\s*(DELETE|INSERT|UPDATE)\\b`,
  "is",
);

export function parseTriggerDetails(sql: string): { event: string; timing: string } {
  let cleanSql = "";
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const nextChar = sql[i + 1] || "";

    if (inLineComment) {
      if (char === "\n" || char === "\r") {
        inLineComment = false;
        cleanSql += " ";
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i++;
        cleanSql += " ";
      }
      continue;
    }

    if (!inString) {
      if (char === "-" && nextChar === "-") {
        inLineComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "/" && nextChar === "*") {
        inBlockComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "'" || char === '"' || char === "`" || char === "[") {
        inString = true;
        stringChar = char === "[" ? "]" : char;
        cleanSql += char;
        continue;
      }
    } else if (char === stringChar) {
      if ((char === "'" || char === '"' || char === "`" || char === "]") && nextChar === char) {
        cleanSql += char + char;
        i++;
        continue;
      }
      inString = false;
    }

    cleanSql += char;
  }

  const match = TRIGGER_TIMING_EVENT_REGEX.exec(cleanSql);
  if (match) {
    const timing = match[1] ? match[1].toUpperCase().replace(/\s+/g, " ") : "BEFORE";
    const event = match[2] ? match[2].toUpperCase() : "UNKNOWN";
    return { timing, event };
  }
  return { timing: "BEFORE", event: "UNKNOWN" };
}

export function validateTriggerWhenClause(rawWhenClause: string | undefined): string | undefined {
  if (rawWhenClause === undefined || rawWhenClause.trim() === "") return undefined;
  if (rawWhenClause.includes("\x00")) {
    throw new ValidationError("WHEN clause cannot contain null bytes");
  }
  const normalizedWhenClause = rawWhenClause.trim().replace(/^WHEN(?:\s+|(?=\()|$)/i, "").trim();
  if (normalizedWhenClause === "") {
    throw new ValidationError("WHEN clause cannot be empty");
  }

  let wString = false, wDouble = false, wBacktick = false, wBracket = false;
  let wLineComment = false, wBlockComment = false;
  let wParenDepth = 0;
  let hasWhenContent = false;
  for (let i = 0; i < normalizedWhenClause.length; i++) {
    const c = normalizedWhenClause[i];
    const next = normalizedWhenClause[i + 1] || "";

    if (wLineComment) { if (c === "\n") wLineComment = false; continue; }
    if (wBlockComment) { if (c === "*" && next === "/") { wBlockComment = false; i++; } continue; }

    if (wString) { if (c === "'") { if (next === "'") i++; else wString = false; } continue; }
    if (wDouble) { if (c === '"') { if (next === '"') i++; else wDouble = false; } continue; }
    if (wBacktick) { if (c === "`") { if (next === "`") i++; else wBacktick = false; } continue; }
    if (wBracket) { if (c === "]") wBracket = false; continue; }

    if (c === "-" && next === "-") { wLineComment = true; i++; continue; }
    if (c === "/" && next === "*") { wBlockComment = true; i++; continue; }

    if (c === "'") { wString = true; hasWhenContent = true; continue; }
    if (c === '"') { wDouble = true; hasWhenContent = true; continue; }
    if (c === "`") { wBacktick = true; hasWhenContent = true; continue; }
    if (c === "[") { wBracket = true; hasWhenContent = true; continue; }

    if (c === "(") { wParenDepth++; hasWhenContent = true; continue; }
    if (c === ")") {
      wParenDepth--;
      if (wParenDepth < 0) {
        throw new ValidationError("Invalid WHEN clause: unbalanced parentheses");
      }
      hasWhenContent = true;
      continue;
    }
    if (c === ";") {
      throw new ValidationError("Invalid WHEN clause: cannot contain semicolons outside string literals");
    }
    if (c && c.trim() !== "") hasWhenContent = true;
  }

  if (wString || wDouble || wBacktick || wBracket || wBlockComment) {
    throw new ValidationError("Invalid WHEN clause: unclosed quote or block comment");
  }
  if (wParenDepth !== 0) {
    throw new ValidationError("Invalid WHEN clause: unbalanced parentheses");
  }
  if (!hasWhenContent) {
    throw new ValidationError("WHEN clause cannot be empty");
  }
  return normalizedWhenClause;
}

export function validateTriggerBody(rawBody: string): { body: string; lastSignificantChar: string } {
  if (rawBody.includes("\x00")) {
    throw new ValidationError("Trigger body cannot contain null bytes");
  }
  const body = rawBody.trim();
  if (!body) {
    throw new ValidationError("Trigger body cannot be empty");
  }

  let inString = false, inDoubleQuote = false, inBacktick = false, inBracket = false;
  let inLineComment = false, inBlockComment = false;
  let lastSignificantChar = "";
  let hasStatementContent = false;

  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    const next = body[i + 1] || "";

    if (inLineComment) { if (c === "\n") inLineComment = false; continue; }
    if (inBlockComment) { if (c === "*" && next === "/") { inBlockComment = false; i++; } continue; }

    if (inString) { if (c === "'") { if (next === "'") i++; else inString = false; } continue; }
    if (inDoubleQuote) { if (c === '"') { if (next === '"') i++; else inDoubleQuote = false; } continue; }
    if (inBacktick) { if (c === "`") { if (next === "`") i++; else inBacktick = false; } continue; }
    if (inBracket) { if (c === "]") inBracket = false; continue; }

    if (c === "-" && next === "-") { inLineComment = true; i++; continue; }
    if (c === "/" && next === "*") { inBlockComment = true; i++; continue; }

    if (c === "'") { inString = true; lastSignificantChar = c; hasStatementContent = true; continue; }
    if (c === '"') { inDoubleQuote = true; lastSignificantChar = c; hasStatementContent = true; continue; }
    if (c === "`") { inBacktick = true; lastSignificantChar = c; hasStatementContent = true; continue; }
    if (c === "[") { inBracket = true; lastSignificantChar = c; hasStatementContent = true; continue; }

    if (c && c.trim() !== "") {
      lastSignificantChar = c;
      if (c !== ";") hasStatementContent = true;
    }
  }

  if (inString || inDoubleQuote || inBacktick || inBracket || inBlockComment) {
    throw new ValidationError("Invalid trigger body: unclosed quote or block comment");
  }
  if (!hasStatementContent) {
    throw new ValidationError("Trigger body cannot be empty");
  }

  return { body, lastSignificantChar };
}

async function checkLiteralTriggerInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  rawUnquotedTrigger: string,
): Promise<boolean> {
  const checkSql =
    schemaName.toLowerCase() === "temp"
      ? `SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
      : `SELECT 1 FROM ${quoteSingleIdentifier(schemaName)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
  try {
    const literalRes = await adapter.executeReadQuery(checkSql, [rawUnquotedTrigger]);
    return (literalRes.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

async function checkLiteralTriggerInKnownSchemas(
  adapter: SqliteAdapter,
  knownSchemas: string[],
  rawUnquotedTrigger: string,
): Promise<boolean> {
  const checkSchemas = knownSchemas.map((s) =>
    s.toLowerCase() === "temp"
      ? `SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
      : `SELECT 1 FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`,
  );
  try {
    const literalRes = await adapter.executeReadQuery(
      checkSchemas.join(" UNION ALL "),
      Array.from({ length: knownSchemas.length }, () => rawUnquotedTrigger),
    );
    return (literalRes.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function resolveTriggerNameAndSchema(
  adapter: SqliteAdapter,
  name: string,
  explicitSchema: string | undefined,
  ifNotExists?: boolean,
): Promise<{
  actualTriggerName: string;
  triggerSchema: string | undefined;
  rawUnquotedTrigger: string;
  unquotedTriggeredCandidate: string | undefined;
}> {
  const trimmedName = name.trim();
  const rawUnquotedTrigger = unquoteIdentifier(trimmedName);
  const entirelyQuotedTrigger = isEntirelyQuotedIdentifier(trimmedName);
  const parsedName = parseTableReference(trimmedName);
  const parsedUnquotedName = entirelyQuotedTrigger ? parseTableReference(rawUnquotedTrigger) : undefined;
  let actualTriggerName = parsedName.schema === "" ? rawUnquotedTrigger : parsedName.table;
  let triggerSchema = parsedName.schema !== undefined && parsedName.schema !== "" ? parsedName.schema : undefined;

  const knownSchemas =
    triggerSchema !== undefined ||
    explicitSchema !== undefined ||
    (parsedUnquotedName?.schema !== undefined && parsedUnquotedName.schema !== "")
      ? await getDatabaseSchemas(adapter)
      : [];
  const isKnownSchema = (s: string): boolean => knownSchemas.some((k) => k.toLowerCase() === s.toLowerCase());

  if (
    entirelyQuotedTrigger &&
    triggerSchema === undefined &&
    parsedUnquotedName?.schema !== undefined &&
    parsedUnquotedName.schema !== "" &&
    parsedUnquotedName.table.trim() !== "" &&
    isKnownSchema(parsedUnquotedName.schema) &&
    (explicitSchema === undefined || explicitSchema.toLowerCase() === parsedUnquotedName.schema.toLowerCase())
  ) {
    triggerSchema = parsedUnquotedName.schema;
    actualTriggerName = parsedUnquotedName.table;
  }

  if (explicitSchema !== undefined) {
    if (triggerSchema !== undefined && triggerSchema.toLowerCase() !== explicitSchema.toLowerCase()) {
      const literalExistsInSchema = ifNotExists
        ? await checkLiteralTriggerInSchema(adapter, explicitSchema, rawUnquotedTrigger)
        : false;
      if (!literalExistsInSchema && isKnownSchema(triggerSchema)) {
        throw new ValidationError(`Schema mismatch: trigger schema '${triggerSchema}' does not match schema '${explicitSchema}'`);
      }
      actualTriggerName = rawUnquotedTrigger;
    }
    triggerSchema = explicitSchema;
  } else if (triggerSchema !== undefined && !isKnownSchema(triggerSchema)) {
    const foundLiteral =
      ifNotExists && (await checkLiteralTriggerInKnownSchemas(adapter, knownSchemas, rawUnquotedTrigger));
    if (foundLiteral) {
      actualTriggerName = rawUnquotedTrigger;
      triggerSchema = undefined;
    } else {
      throw databaseNotFoundError(triggerSchema);
    }
  }

  const unquotedTriggeredCandidate =
    parsedUnquotedName?.schema !== undefined && parsedUnquotedName.schema !== "" && isKnownSchema(parsedUnquotedName.schema)
      ? parsedUnquotedName.table
      : undefined;

  return { actualTriggerName, triggerSchema, rawUnquotedTrigger, unquotedTriggeredCandidate };
}

export async function validateTriggerTargetType(
  adapter: SqliteAdapter,
  actualTableName: string,
  targetSchemaForType: string | null,
  timing: string,
): Promise<{ targetType: string; isWithoutRowid: boolean }> {
  let pragmaQuery = "SELECT schema, type, wr FROM pragma_table_list(?) WHERE type IN ('table', 'view', 'virtual', 'shadow')";
  const pragmaParams: string[] = [actualTableName];
  if (targetSchemaForType) {
    pragmaQuery += " AND LOWER(schema) = LOWER(?)";
    pragmaParams.push(targetSchemaForType);
  }

  const typeCheck = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
  let selectedTargetRow: Record<string, unknown> | undefined;
  if (targetSchemaForType) {
    selectedTargetRow = typeCheck.rows?.[0];
  } else {
    const rows = typeCheck.rows ?? [];
    const tempRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "temp");
    const mainRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "main");
    selectedTargetRow = tempRow ?? mainRow ?? rows[0];
  }
  const targetType = selectedTargetRow ? rowString(selectedTargetRow, "type") : "";
  const isWithoutRowid = selectedTargetRow !== undefined && (selectedTargetRow["wr"] === 1 || selectedTargetRow["wr"] === "1");

  if (timing === "INSTEAD OF" && targetType !== "view") {
    throw new ValidationError("INSTEAD OF triggers can only be created on views, not tables", "SQLITE_LIMITATION");
  }
  if (timing !== "INSTEAD OF" && targetType === "view") {
    throw new ValidationError("BEFORE and AFTER triggers can only be created on tables, not views", "SQLITE_LIMITATION");
  }
  if (targetType === "virtual") {
    throw new ValidationError("Cannot create triggers on virtual tables", "SQLITE_LIMITATION");
  }
  if (targetType === "shadow") {
    throw new ValidationError(
      "Cannot create triggers on virtual-table shadow tables",
      "SHADOW_TABLE_PROTECTED",
      {
        suggestion:
          "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Create triggers on regular base tables or views instead.",
      },
    );
  }
  return { targetType, isWithoutRowid };
}

async function recoverCreateTriggerSchemaSwap(
  adapter: SqliteAdapter,
  input: CreateTriggerInput,
  rawInputSchema: string,
  originalError: unknown,
): Promise<{ input: CreateTriggerInput; explicitSchema: string }> {
  try {
    const swappedSchema = await resolveExplicitSchema(adapter, input.name);
    await resolveScopedTableRef(
      adapter,
      input.table,
      !input.temporary && swappedSchema.toLowerCase() !== "temp"
        ? swappedSchema
        : undefined,
      true,
    );
    return {
      input: { ...input, name: rawInputSchema, schema: swappedSchema },
      explicitSchema: swappedSchema,
    };
  } catch {
    // Fall through to try swapped (table, schema)
  }

  try {
    const swappedSchema = await resolveExplicitSchema(adapter, input.table);
    await resolveScopedTableRef(
      adapter,
      rawInputSchema,
      !input.temporary && swappedSchema.toLowerCase() !== "temp"
        ? swappedSchema
        : undefined,
      true,
    );
    return {
      input: { ...input, table: rawInputSchema, schema: swappedSchema },
      explicitSchema: swappedSchema,
    };
  } catch {
    // Fall through to check system/reserved trigger disambiguation
  }

  const unquotedRawSchema = unquoteIdentifier(rawInputSchema.trim()).trim();
  const unquotedRawName = unquoteIdentifier(input.name.trim()).trim();
  if (
    (isSpatialiteSystemTrigger(unquotedRawSchema) ||
      unquotedRawSchema.toLowerCase().startsWith("sqlite_")) &&
    !isSpatialiteSystemTrigger(unquotedRawName) &&
    !unquotedRawName.toLowerCase().startsWith("sqlite_")
  ) {
    throw databaseNotFoundError(unquotedRawName);
  }
  throw originalError;
}

export async function resolveCreateTriggerExplicitSchema(
  adapter: SqliteAdapter,
  rawInput: CreateTriggerInput,
  isCodeMode = false,
): Promise<{ input: CreateTriggerInput; explicitSchema: string | undefined }> {
  let input = rawInput;
  if (
    isCodeMode &&
    input.schema === undefined &&
    input.whenClause !== undefined &&
    input.when === undefined &&
    !/[\s=<>!;()]|^when\b|^(?:new|old)\./i.test(input.whenClause.trim())
  ) {
    try {
      const candidateSchema = await resolveExplicitSchema(
        adapter,
        input.whenClause,
      );
      const nextInput: CreateTriggerInput = {
        ...input,
        schema: candidateSchema,
      };
      Reflect.deleteProperty(nextInput, "whenClause");
      input = nextInput;
    } catch {
      // Not a known database schema; keep as whenClause
    }
  }

  if (input.schema === undefined) {
    return { input, explicitSchema: undefined };
  }

  const rawInputSchema = input.schema;
  try {
    const explicitSchema = await resolveExplicitSchema(adapter, rawInputSchema);
    return { input, explicitSchema };
  } catch (error: unknown) {
    if (!isCodeMode || !(error instanceof ResourceNotFoundError)) {
      throw error;
    }
    return recoverCreateTriggerSchemaSwap(adapter, input, rawInputSchema, error);
  }
}
