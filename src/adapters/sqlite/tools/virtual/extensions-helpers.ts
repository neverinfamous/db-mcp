import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  RTREE_ID_COL_KEYS,
  SERIES_COL_KEYS,
  fetchAttachedDbNames,
  resolveShiftedTableTarget,
  parseExtensionTableRef,
  parseRequestedSchema,
  inspectExtensionColumnOrder,
  type ParsedExtensionTableRef,
  type RequestedSchemaInfo,
  type ExtensionColumnOrderInfo,
  type TargetResolutionInput,
  type TargetResolutionOptions,
  type TargetSchemaResolution,
} from "./extensions-target-helpers.js";

export {
  splitFirstUnquotedDot,
  validateSingleColumnIdentifier,
} from "./extensions-column-helpers.js";
export { RTREE_ID_COL_KEYS, SERIES_COL_KEYS };

function resolveColSwappedRequestedSchema(
  currentSchema: string,
  input: TargetResolutionInput,
  ref: ParsedExtensionTableRef,
  schemaInfo: RequestedSchemaInfo,
  colOrder: ExtensionColumnOrderInfo,
  dbNames: readonly string[],
  options: TargetResolutionOptions | undefined,
): TargetSchemaResolution {
  const isCodeMode = options?.isCodeMode === true;
  const { parsed, rawUnquotedTable } = ref;
  const colCandidateRaw =
    options?.isRtree === true
      ? colOrder.hasExplicitIdColParam
        ? input.idColumn
        : undefined
      : colOrder.hasExplicitSeriesColParam
        ? input.columnName
        : undefined;
  const colCandidateUnquoted =
    typeof colCandidateRaw === "string"
      ? unquoteIdentifier(colCandidateRaw.trim()).trim()
      : "";
  const colSwappedDb =
    isCodeMode && parsed.schema === undefined && colCandidateUnquoted !== ""
      ? dbNames.find((n) => n.toLowerCase() === colCandidateUnquoted.toLowerCase())
      : undefined;
  if (colSwappedDb !== undefined) {
    quoteSingleIdentifier(rawUnquotedTable);
    return {
      targetSchema: colSwappedDb,
      actualTableName: rawUnquotedTable,
      displayTable: `${colSwappedDb}.${rawUnquotedTable}`,
      ...(options?.isRtree === true
        ? { shiftedIdColumn: currentSchema }
        : { shiftedColumnName: currentSchema }),
    };
  }

  if (!schemaInfo.isQuotedSchema && currentSchema.includes(".")) {
    throw new InvalidIdentifierError(
      input.schema ?? currentSchema,
      "Schema name cannot contain unquoted dots",
    );
  }
  throw new ResourceNotFoundError(
    `Database schema '${currentSchema}' not found`,
    "DATABASE_NOT_FOUND",
    {
      resourceType: "database",
      resourceName: currentSchema,
    },
  );
}

function resolveMissingRequestedSchema(
  currentSchema: string,
  input: TargetResolutionInput,
  ref: ParsedExtensionTableRef,
  schemaInfo: RequestedSchemaInfo,
  colOrder: ExtensionColumnOrderInfo,
  dbNames: readonly string[],
  options: TargetResolutionOptions | undefined,
): TargetSchemaResolution {
  const isCodeMode = options?.isCodeMode === true;
  const { parsed, rawUnquotedTable } = ref;

  const swappedDb =
    isCodeMode && parsed.schema === undefined
      ? dbNames.find((n) => n.toLowerCase() === rawUnquotedTable.toLowerCase())
      : undefined;
  if (swappedDb === undefined) {
    return resolveColSwappedRequestedSchema(
      currentSchema,
      input,
      ref,
      schemaInfo,
      colOrder,
      dbNames,
      options,
    );
  }
  if (
    colOrder.hasExplicitIdColParam &&
    colOrder.idColBeforeSchema &&
    typeof input.idColumn === "string" &&
    input.idColumn.trim() !== ""
  ) {
    const actualTableName = resolveShiftedTableTarget(
      input.idColumn,
      swappedDb,
      dbNames,
      input.idColumn,
    );
    return {
      targetSchema: swappedDb,
      actualTableName,
      displayTable: `${swappedDb}.${actualTableName}`,
      shiftedIdColumn: currentSchema,
    };
  }
  const actualTableName = resolveShiftedTableTarget(
    currentSchema,
    swappedDb,
    dbNames,
    input.schema ?? currentSchema,
  );
  return {
    targetSchema: swappedDb,
    actualTableName,
    displayTable: `${swappedDb}.${actualTableName}`,
  };
}

function resolveWithRequestedSchema(
  currentSchema: string,
  input: TargetResolutionInput,
  ref: ParsedExtensionTableRef,
  schemaInfo: RequestedSchemaInfo,
  colOrder: ExtensionColumnOrderInfo,
  dbNames: readonly string[],
  options: TargetResolutionOptions | undefined,
): TargetSchemaResolution {
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === currentSchema.toLowerCase(),
  );
  if (!matchedDb) {
    return resolveMissingRequestedSchema(
      currentSchema,
      input,
      ref,
      schemaInfo,
      colOrder,
      dbNames,
      options,
    );
  }

  const { parsed, rawUnquotedTable, parsedUnquoted } = ref;
  let actualTableName = rawUnquotedTable;
  let displayTable = `${currentSchema}.${input.tableName}`;

  if (parsed.schema !== undefined && parsed.schema !== "") {
    if (parsed.schema.toLowerCase() === currentSchema.toLowerCase()) {
      actualTableName = parsed.table;
      displayTable = `${currentSchema}.${parsed.table}`;
    } else if (
      dbNames.some((n) => n.toLowerCase() === parsed.schema?.toLowerCase())
    ) {
      throw new ValidationError(
        `Conflicting schema definitions: '${currentSchema}' vs '${parsed.schema}'`,
        "VALIDATION_ERROR",
      );
    }
  } else if (
    parsedUnquoted !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== ""
  ) {
    if (parsedUnquoted.schema.toLowerCase() === currentSchema.toLowerCase()) {
      actualTableName = parsedUnquoted.table;
      displayTable = `${currentSchema}.${parsedUnquoted.table}`;
    } else if (
      dbNames.some((n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase())
    ) {
      throw new ValidationError(
        `Conflicting schema definitions: '${currentSchema}' vs '${parsedUnquoted.schema}'`,
        "VALIDATION_ERROR",
      );
    }
  }
  quoteSingleIdentifier(actualTableName);
  return { targetSchema: matchedDb, actualTableName, displayTable };
}

function resolveUnqualifiedExtensionTarget(
  input: TargetResolutionInput,
  ref: ParsedExtensionTableRef,
  colOrder: ExtensionColumnOrderInfo,
  dbNames: readonly string[],
  options: TargetResolutionOptions | undefined,
): TargetSchemaResolution {
  const isCodeMode = options?.isCodeMode === true;
  const { parsed, rawUnquotedTable } = ref;
  const matchedAttachedDb =
    isCodeMode &&
    colOrder.hasExplicitIdColParam &&
    typeof input.idColumn === "string" &&
    input.idColumn.trim() !== "" &&
    !["main", "temp"].includes(rawUnquotedTable.toLowerCase())
      ? dbNames.find((n) => n.toLowerCase() === rawUnquotedTable.toLowerCase())
      : undefined;
  if (matchedAttachedDb !== undefined && typeof input.idColumn === "string") {
    const actualTableName = resolveShiftedTableTarget(
      input.idColumn,
      matchedAttachedDb,
      dbNames,
      input.idColumn,
    );
    return {
      targetSchema: matchedAttachedDb,
      actualTableName,
      displayTable: `${matchedAttachedDb}.${actualTableName}`,
      shiftedIdColumn: "id",
    };
  }

  const colCandidateRaw =
    options?.isRtree === true
      ? colOrder.hasExplicitIdColParam
        ? input.idColumn
        : undefined
      : colOrder.hasExplicitSeriesColParam
        ? input.columnName
        : undefined;
  const colCandidateUnquoted =
    typeof colCandidateRaw === "string"
      ? unquoteIdentifier(colCandidateRaw.trim()).trim()
      : "";
  const matchedColAttachedDb =
    isCodeMode &&
    colCandidateUnquoted !== "" &&
    !["main", "temp"].includes(colCandidateUnquoted.toLowerCase())
      ? dbNames.find((n) => n.toLowerCase() === colCandidateUnquoted.toLowerCase())
      : undefined;
  quoteSingleIdentifier(parsed.table);
  if (matchedColAttachedDb !== undefined) {
    return {
      targetSchema: matchedColAttachedDb,
      actualTableName: parsed.table,
      displayTable: `${matchedColAttachedDb}.${parsed.table}`,
      ...(options?.isRtree === true
        ? { shiftedIdColumn: "id" }
        : { shiftedColumnName: "value" }),
    };
  }

  return {
    targetSchema: undefined,
    actualTableName: parsed.table,
    displayTable: input.tableName,
  };
}

function resolveWithoutRequestedSchema(
  input: TargetResolutionInput,
  ref: ParsedExtensionTableRef,
  colOrder: ExtensionColumnOrderInfo,
  dbNames: readonly string[],
  options: TargetResolutionOptions | undefined,
): TargetSchemaResolution {
  const { parsed, rawUnquotedTable, parsedUnquoted } = ref;

  if (parsed.schema !== undefined) {
    const matchedDb =
      parsed.schema !== ""
        ? dbNames.find((n) => n.toLowerCase() === parsed.schema?.toLowerCase())
        : undefined;
    const actualTableName =
      matchedDb !== undefined ? parsed.table : rawUnquotedTable;
    quoteSingleIdentifier(actualTableName);
    return {
      targetSchema: matchedDb,
      actualTableName,
      displayTable: input.tableName,
    };
  }

  if (
    parsedUnquoted !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== ""
  ) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      quoteSingleIdentifier(parsedUnquoted.table);
      return {
        targetSchema: matchedDb,
        actualTableName: parsedUnquoted.table,
        displayTable: `${matchedDb}.${parsedUnquoted.table}`,
      };
    }
    quoteSingleIdentifier(parsed.table);
    return {
      targetSchema: undefined,
      actualTableName: parsed.table,
      displayTable: input.tableName,
    };
  }

  return resolveUnqualifiedExtensionTarget(
    input,
    ref,
    colOrder,
    dbNames,
    options,
  );
}

export async function resolveTargetTableName(
  adapter: SqliteAdapter,
  input: TargetResolutionInput,
  options?: TargetResolutionOptions,
): Promise<{
  safeTableName: string;
  qualifiedTableName: string;
  displayTable: string;
  actualTableName: string;
  effectiveSchema: string;
  shiftedIdColumn?: string;
  shiftedColumnName?: string;
}> {
  const isCodeMode = options?.isCodeMode === true;
  const ref = parseExtensionTableRef(input.tableName, isCodeMode);
  const schemaInfo = parseRequestedSchema(input.schema, isCodeMode);
  const dbNames = await fetchAttachedDbNames(adapter);
  const colOrder = inspectExtensionColumnOrder(input, options);

  const resolution =
    schemaInfo.requestedSchema !== undefined
      ? resolveWithRequestedSchema(
          schemaInfo.requestedSchema,
          input,
          ref,
          schemaInfo,
          colOrder,
          dbNames,
          options,
        )
      : resolveWithoutRequestedSchema(
          input,
          ref,
          colOrder,
          dbNames,
          options,
        );

  const effectiveSchema = resolution.targetSchema ?? "main";
  const safeTableName = resolution.targetSchema
    ? `${quoteSingleIdentifier(resolution.targetSchema)}.${quoteSingleIdentifier(resolution.actualTableName)}`
    : quoteSingleIdentifier(resolution.actualTableName);
  const qualifiedTableName = `${quoteSingleIdentifier(effectiveSchema)}.${quoteSingleIdentifier(resolution.actualTableName)}`;

  return {
    safeTableName,
    qualifiedTableName,
    displayTable: resolution.displayTable,
    actualTableName: resolution.actualTableName,
    effectiveSchema,
    ...(resolution.shiftedIdColumn !== undefined
      ? { shiftedIdColumn: resolution.shiftedIdColumn }
      : {}),
    ...(resolution.shiftedColumnName !== undefined
      ? { shiftedColumnName: resolution.shiftedColumnName }
      : {}),
  };
}
