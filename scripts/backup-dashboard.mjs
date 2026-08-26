/**
 * db-mcp — Backup Datadog Dashboard
 *
 * Downloads the Datadog dashboard via `pup` CLI and saves it to
 * examples/observability/datadog-dashboard.json, stripping Datadog-internal
 * fields to keep only the portable dashboard definition.
 *
 * Usage:
 *   node scripts/backup-dashboard.mjs
 *
 * Prerequisites:
 *   - `pup` CLI installed and authenticated (DD_API_KEY set)
 *   - DASHBOARD_ID configured below (from initial upload)
 */

import { execSync } from "child_process";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

// ── Dashboard config ──
// Set this to the Datadog dashboard ID after first upload:
const DASHBOARD_ID = "n8p-2aq-fwf";
const DASHBOARD_FILE = join(
  projectRoot,
  "examples",
  "observability",
  "datadog-dashboard.json",
);

if (DASHBOARD_ID === "") {
  console.error(
    "Error: DASHBOARD_ID is not configured. Run upload-dashboard.mjs first.",
  );
  process.exit(1);
}

console.log(`Downloading dashboard ${DASHBOARD_ID}...`);

try {
  // Download and strip to portable fields only (matches ecosystem pattern)
  const jqFilter = `{title, description, widgets, template_variables, layout_type, notify_list, pause_auto_refresh, reflow_type}`;
  const output = execSync(
    `pup dashboards get ${DASHBOARD_ID} -o json --jq "${jqFilter}"`,
    { encoding: "utf-8" },
  );

  // Compare with existing file to avoid unnecessary writes
  if (existsSync(DASHBOARD_FILE)) {
    const existing = readFileSync(DASHBOARD_FILE, "utf-8");
    if (existing === output) {
      console.log("  → Dashboard unchanged, skipping write.");
      process.exit(0);
    }
  }

  writeFileSync(DASHBOARD_FILE, output, "utf-8");
  console.log(`✅ Dashboard saved to ${DASHBOARD_FILE}`);
} catch (error) {
  console.error(`Error downloading dashboard: ${error.message}`);
  process.exit(1);
}
