/**
 * Error shape guards
 *
 * Type-safe accessors for inspecting `code` / `details` on unknown thrown
 * values without structural casts.
 */

/**
 * Return the `code` property of an unknown thrown value, if present.
 */
export function getErrorCode(err: unknown): unknown {
  return typeof err === "object" && err !== null && "code" in err
    ? err.code
    : undefined;
}

/**
 * Return `details.resourceName` of an unknown thrown value, if present.
 */
export function getErrorResourceName(err: unknown): unknown {
  if (typeof err !== "object" || err === null || !("details" in err)) {
    return undefined;
  }
  const details = err.details;
  return typeof details === "object" &&
    details !== null &&
    "resourceName" in details
    ? details.resourceName
    : undefined;
}

/**
 * True when the error is a COLUMN_NOT_FOUND for the implicit `rowid`
 * column (e.g. WITHOUT ROWID tables or views).
 */
export function isRowidColumnNotFound(err: unknown): boolean {
  return (
    getErrorCode(err) === "COLUMN_NOT_FOUND" &&
    getErrorResourceName(err) === "rowid"
  );
}
