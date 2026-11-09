/**
 * Schema Diff Helpers
 *
 * Pure comparison helpers and raw endpoint inspection for sqlite_schema_diff.
 */

export type DiffSection = "tables" | "views" | "indexes" | "triggers";
export type Severity = "none" | "low" | "medium" | "high";

export interface ColumnChange {
  type:
    | "column_added"
    | "column_removed"
    | "column_type_changed"
    | "column_nullable_changed"
    | "column_pk_changed"
    | "column_default_changed"
    | "column_count_changed";
  column?: string;
  baseline?: string;
  target?: string;
}

export interface TableColumn {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: unknown;
}

export interface NamedItem {
  name: string;
}

export interface NamedWithTable {
  name: string;
  table: string;
}

export interface SqlItem extends NamedItem {
  sql: string;
  table?: string;
}

/**
 * Inspect raw diff endpoint to detect listTables or single-table describeTable payloads.
 */
export function inspectRawDiffEndpoint(raw: unknown): {
  fromListTables: boolean;
  singleTableScope: boolean;
} {
  let val = raw;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        val = JSON.parse(trimmed) as unknown;
      } catch {
        return { fromListTables: false, singleTableScope: false };
      }
    }
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    val = Object.fromEntries(
      Array.from((val as Map<unknown, unknown>).entries(), ([k, v]) => [
        String(k),
        v,
      ]),
    );
  }
  if (Array.isArray(val)) {
    const fromListTables =
      val.length > 0 &&
      val.some(
        (t) =>
          typeof t === "object" &&
          t !== null &&
          typeof Reflect.get(t, "type") === "string",
      );
    return { fromListTables, singleTableScope: false };
  }
  if (typeof val === "object" && val !== null) {
    const rawTables: unknown = Reflect.get(val, "tables");
    if (Array.isArray(rawTables)) {
      const fromListTables =
        rawTables.length > 0 &&
        rawTables.some(
          (t) =>
            typeof t === "object" &&
            t !== null &&
            typeof Reflect.get(t, "type") === "string",
        );
      return { fromListTables, singleTableScope: false };
    }
    const singleTableScope =
      Reflect.get(val, "views") === undefined &&
      Reflect.get(val, "indexes") === undefined &&
      Reflect.get(val, "triggers") === undefined &&
      Array.isArray(Reflect.get(val, "columns")) &&
      (typeof Reflect.get(val, "table") === "string" ||
        typeof Reflect.get(val, "tableName") === "string" ||
        typeof Reflect.get(val, "name") === "string");
    return { fromListTables: false, singleTableScope };
  }
  return { fromListTables: false, singleTableScope: false };
}

/**
 * Diff two sets of named items — returns added, removed, and common names.
 */
export function diffNameSets<T extends NamedItem>(
  baseline: T[],
  target: T[],
): { added: T[]; removed: T[]; common: [T, T][] } {
  const baseMap = new Map<string, T>();
  for (const b of baseline) baseMap.set(b.name.toLowerCase(), b);

  const targetMap = new Map<string, T>();
  for (const t of target) targetMap.set(t.name.toLowerCase(), t);

  const added = target.filter((t) => !baseMap.has(t.name.toLowerCase()));
  const removed = baseline.filter((b) => !targetMap.has(b.name.toLowerCase()));
  const common: [T, T][] = [];
  for (const [lowerName, baseItem] of baseMap) {
    const targetItem = targetMap.get(lowerName);
    if (targetItem) {
      common.push([baseItem, targetItem]);
    }
  }

  return { added, removed, common };
}

/**
 * Compare columns between two table snapshots.
 */
export function diffTableColumns(
  baselineColumns: TableColumn[],
  targetColumns: TableColumn[],
): ColumnChange[] {
  const changes: ColumnChange[] = [];
  const baseMap = new Map<string, TableColumn>();
  for (const c of baselineColumns) baseMap.set(c.name.toLowerCase(), c);

  const targetMap = new Map<string, TableColumn>();
  for (const c of targetColumns) targetMap.set(c.name.toLowerCase(), c);

  // Added columns
  for (const [lowerName, targetCol] of targetMap) {
    if (!baseMap.has(lowerName)) {
      changes.push({ type: "column_added", column: targetCol.name });
    }
  }

  // Removed columns
  for (const [lowerName, baseCol] of baseMap) {
    if (!targetMap.has(lowerName)) {
      changes.push({ type: "column_removed", column: baseCol.name });
    }
  }

  // Modified columns
  for (const [lowerName, baseCol] of baseMap) {
    const targetCol = targetMap.get(lowerName);
    if (!targetCol) continue;

    if (
      baseCol.type.trim().toLowerCase() !== targetCol.type.trim().toLowerCase()
    ) {
      changes.push({
        type: "column_type_changed",
        column: baseCol.name,
        baseline: baseCol.type,
        target: targetCol.type,
      });
    }
    if (baseCol.nullable !== targetCol.nullable) {
      changes.push({
        type: "column_nullable_changed",
        column: baseCol.name,
        baseline: String(baseCol.nullable),
        target: String(targetCol.nullable),
      });
    }
    if (baseCol.primaryKey !== targetCol.primaryKey) {
      changes.push({
        type: "column_pk_changed",
        column: baseCol.name,
        baseline: String(baseCol.primaryKey),
        target: String(targetCol.primaryKey),
      });
    }
    const serializeDefaultValue = (val: unknown): string =>
      JSON.stringify(val ?? null, (_key, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      );
    const baseDef = serializeDefaultValue(baseCol.defaultValue);
    const targetDef = serializeDefaultValue(targetCol.defaultValue);
    if (baseDef !== targetDef) {
      changes.push({
        type: "column_default_changed",
        column: baseCol.name,
        baseline: baseDef,
        target: targetDef,
      });
    }
  }

  return changes;
}

/**
 * Compute overall severity from change counts.
 *
 * - none:   0 changes
 * - low:    only additions (backward compatible)
 * - medium: modifications (column type changes, SQL changes)
 * - high:   removals (breaking changes)
 */
export function computeSeverity(
  addedCount: number,
  removedCount: number,
  modifiedCount: number,
): Severity {
  if (addedCount + removedCount + modifiedCount === 0) return "none";
  if (removedCount > 0) return "high";
  if (modifiedCount > 0) return "medium";
  return "low";
}
