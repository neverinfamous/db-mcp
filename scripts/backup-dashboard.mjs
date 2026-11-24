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
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

function resolveDashboardId(argv) {
  const args = argv.slice(2);
  let cliId = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: DD_DASHBOARD_ID=<id> node scripts/backup-dashboard.mjs [dashboard-id]",
      );
      process.exit(0);
    }
    if (arg === "--id" && args[i + 1]) {
      cliId = args[++i].trim();
      continue;
    }
    if (!arg.startsWith("-")) {
      cliId = arg.trim();
      continue;
    }
    console.error(`Error: Unknown option '${arg}'`);
    process.exit(2);
  }
  return cliId || (process.env["DD_DASHBOARD_ID"] ?? "").trim();
}

const DASHBOARD_ID = resolveDashboardId(process.argv);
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
  // Download and strip to portable fields only (matches ecosystem pattern)
  const jqFilter = `{title, description, widgets, template_variables, layout_type, notify_list, pause_auto_refresh, reflow_type}`;
  const output = execFileSync(
    "pup",
    ["dashboards", "get", DASHBOARD_ID, "--read-only", "-o", "json", "--jq", jqFilter],
    { encoding: "utf-8", windowsHide: true },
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
