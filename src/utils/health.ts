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
        await fs.access(db.connectionString, fs.constants.F_OK);
      } catch {
        errors.push(`Cannot access database at ${db.connectionString} (File does not exist)`);
        continue;
      }
      
      try {
        await fs.access(db.connectionString, fs.constants.R_OK | fs.constants.W_OK);
      } catch {
        errors.push(`Insufficient permissions for database at ${db.connectionString} (Needs Read/Write access)`);
      }
    }
  }
  
  return errors;
}
