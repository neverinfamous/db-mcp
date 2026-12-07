/**
 * db-mcp — Backup Datadog Dashboard
 *
 * Downloads a Datadog dashboard via `pup` CLI and saves it to
 * examples/observability/datadog-dashboard.json, stripping Datadog-internal
 * fields to keep only the portable dashboard definition.
 *
 * Usage:
 *   DD_DASHBOARD_ID=<id> node scripts/backup-dashboard.mjs
 *   node scripts/backup-dashboard.mjs <dashboard-id>
 *
 * Prerequisites:
 *   - `pup` CLI installed and authenticated (DD_API_KEY set)
 *   - `DD_DASHBOARD_ID` env var or CLI argument set
 */

import { execFileSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { resolveDashboardId } from "./lib/dashboard-cli.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

const idResult = resolveDashboardId(process.argv, "backup-dashboard.mjs");
if (idResult.kind === "help") {
  console.log(idResult.message);
  process.exit(0);
}
if (idResult.kind === "error") {
  console.error(idResult.message);
  process.exit(idResult.exitCode);
}
const DASHBOARD_ID = idResult.id;
const DASHBOARD_FILE = join(
  projectRoot,
  "examples",
  "observability",
  "datadog-dashboard.json",
);

if (DASHBOARD_ID === "") {
  console.error(
    "Error: DD_DASHBOARD_ID is not configured. Pass <dashboard-id> or set DD_DASHBOARD_ID.",
  );
  process.exit(1);
}

console.log(`Downloading dashboard ${DASHBOARD_ID}...`);

try {
  // Download and strip to portable fields only (omitting null pause_auto_refresh)
  const jqFilter =
    "{title, description, widgets, template_variables, layout_type, notify_list, reflow_type} + (if .pause_auto_refresh != null then {pause_auto_refresh} else {} end)";
  const output = execFileSync(
    "pup",
    ["dashboards", "get", DASHBOARD_ID, "--read-only", "-o", "json", "--jq", jqFilter],
    { encoding: "utf-8", windowsHide: true },
  );

  const parsed = JSON.parse(output);
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof parsed.title !== "string" ||
    !Array.isArray(parsed.widgets)
  ) {
    throw new Error("Unexpected dashboard JSON structure returned by pup");
  }

  // Compare with existing file to avoid unnecessary writes
  try {
    const existing = readFileSync(DASHBOARD_FILE, "utf-8");
    if (existing === output) {
      console.log("  → Dashboard unchanged, skipping write.");
      process.exit(0);
    }
  } catch (readErr) {
    if (readErr?.code !== "ENOENT") {
      throw readErr;
    }
  }

  writeFileSync(DASHBOARD_FILE, output, "utf-8");
  console.log(`✅ Dashboard saved to ${DASHBOARD_FILE}`);
} catch (error) {
  console.error(`Error downloading dashboard: ${error.message}`);
  process.exit(1);
}
