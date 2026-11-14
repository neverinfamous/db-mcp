/**
 * Vector Delete Parameter Expansion Helpers
 *
 * Normalizes numeric, string, and 64-bit integer IDs into deduplicated
 * parameterized sets for `sqlite_vector_delete`.
 */

import { ValidationError } from "../../../../utils/errors/index.js";

const MIN_INT64 = -9223372036854775808n;
const MAX_INT64 = 9223372036854775807n;

export interface ExpandedDeleteParams {
  expandedIds: (string | number)[];
  unsafeIntStrings: string[];
  sqlParams: string[];
}

/**
 * Expand IDs across exact, stringified, `.0`, and 64-bit integer forms so
 * SQLite INTEGER, REAL, and TEXT columns match reliably via `json_each(?)`.
 */
export function buildExpandedDeleteParams(
  idsList: (string | number)[],
): ExpandedDeleteParams {
  const expIds: (string | number)[] = [];
  const unsafeInts: string[] = [];
  const seenIds = new Set<string>();
  const seenUnsafeInts = new Set<string>();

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
            if (bigVal >= MIN_INT64 && bigVal <= MAX_INT64) {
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
}
