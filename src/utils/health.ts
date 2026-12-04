import fs from "node:fs/promises";
import type { DatabaseConfig } from "../types/index.js";

async function checkSingleDatabase(db: DatabaseConfig): Promise<string | null> {
  if (
    db.type !== "sqlite" ||
    !db.connectionString ||
    db.connectionString === ":memory:"
  ) {
    return null;
  }

  try {
    await fs.access(db.connectionString, fs.constants.F_OK);
  } catch {
    return `Cannot access database at ${db.connectionString} (File does not exist)`;
  }

  try {
    await fs.access(db.connectionString, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    return `Insufficient permissions for database at ${db.connectionString} (Needs Read/Write access)`;
  }

  return null;
}

/**
 * Validates the accessibility of configured databases.
 * @param databases Array of database configurations
 * @returns Array of error messages for inaccessible databases (empty array if all are accessible)
 */
export async function checkDatabaseAccessibility(
  databases: DatabaseConfig[],
): Promise<string[]> {
  const results = await Promise.all(databases.map(checkSingleDatabase));
  return results.filter((err): err is string => err !== null);
}
