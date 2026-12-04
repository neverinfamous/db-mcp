/**
 * Adapter & Schema Fail-Closed Default Invariants
 *
 * Ensures no helper or schema preprocessor under `src/adapters/` defaults
 * `isCodeMode = true` or `allowSwappedSchema = true`, keeping Direct MCP
 * strict unless Code Mode is explicitly threaded.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ADAPTERS_DIR = path.resolve(__dirname, "../../src/adapters");

function collectTsFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
}

describe("Adapter Fail-Closed Defaults", () => {
  it("should never default isCodeMode = true or allowSwappedSchema = true in src/adapters/", () => {
    const files: string[] = [];
    collectTsFiles(ADAPTERS_DIR, files);
    const violations: string[] = [];

    for (const filePath of files) {
      const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = (lines[i] ?? "").trim();
        if (
          line.startsWith("//") ||
          line.startsWith("*") ||
          line.startsWith("/*")
        ) {
          continue;
        }
        if (/\b(?:isCodeMode|allowSwappedSchema)\s*=\s*true\b/.test(line)) {
          const rel = path.relative(ADAPTERS_DIR, filePath).replace(/\\/g, "/");
          violations.push(`${rel}:${String(i + 1)}: ${line}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
