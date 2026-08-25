import fs from "node:fs/promises";
import type { DatabaseConfig } from "../types/index.js";

/**
 * Validates the accessibility of configured databases.
 * @param databases Array of database configurations
 * @returns Array of error messages for inaccessible databases (empty array if all are accessible)
 */
export async function checkDatabaseAccessibility(databases: DatabaseConfig[]): Promise<string[]> {
  const errors: string[] = [];
  
  for (const db of databases) {
    if (db.type === "sqlite" && db.connectionString && db.connectionString !== ":memory:") {
      try {
        await fs.access(db.connectionString);
      } catch {
        errors.push(`Cannot access database at ${db.connectionString}`);
      }
    }
  }
  
  return errors;
}
