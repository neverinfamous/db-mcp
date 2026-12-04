/**
 * db-mcp — Upload Datadog Dashboard
 *
 * Uploads the Datadog dashboard JSON to Datadog via the `pup` CLI.
 * On first run (no ID configured), creates a new dashboard and prints
 * the assigned ID for future updates via `DD_DASHBOARD_ID` or `--id`.
 *
 * Usage:
 *   DD_DASHBOARD_ID=<id> node scripts/upload-dashboard.mjs
 *   node scripts/upload-dashboard.mjs <dashboard-id>
 *
 * Prerequisites:
 *   - `pup` CLI installed and authenticated (DD_API_KEY set)
 *   - Dashboard JSON at examples/observability/datadog-dashboard.json
 */

import { execFileSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

const DASHBOARD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*$/;

function resolveDashboardId(argv) {
  const args = argv.slice(2);
  let cliId = "";
  let idProvided = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfOptions && (arg === "--help" || arg === "-h")) {
      console.log(
        "Usage: DD_DASHBOARD_ID=<id> node scripts/upload-dashboard.mjs [--id <dashboard-id> | <dashboard-id>]",
      );
      process.exit(0);
    }
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg === "--id") {
      if (idProvided) {
        console.error("Error: Duplicate dashboard ID argument");
        process.exit(2);
      }
      const next = args[i + 1];
      if (next === undefined || next.trim() === "") {
        console.error("Error: Missing non-empty value for --id");
        process.exit(2);
      }
      idProvided = true;
      cliId = next.trim();
      i++;
      continue;
    }
    if (!endOfOptions && arg.startsWith("--id=")) {
      if (idProvided) {
        console.error("Error: Duplicate dashboard ID argument");
        process.exit(2);
      }
      const val = arg.slice("--id=".length).trim();
      if (val === "") {
        console.error("Error: --id cannot be empty");
        process.exit(2);
      }
      idProvided = true;
      cliId = val;
      continue;
    }
    if (endOfOptions || !arg.startsWith("-")) {
      if (idProvided) {
        console.error(`Error: Unexpected extra argument '${arg}'`);
        process.exit(2);
      }
      const val = arg.trim();
      if (val === "") {
        console.error("Error: Dashboard ID argument cannot be empty");
        process.exit(2);
      }
      idProvided = true;
      cliId = val;
      continue;
    }
    console.error(`Error: Unknown option '${arg}'`);
    process.exit(2);
  }
  const resolved = cliId || (process.env["DD_DASHBOARD_ID"] ?? "").trim();
  if (resolved !== "" && !DASHBOARD_ID_RE.test(resolved)) {
    console.error(
      `Error: Invalid dashboard ID '${resolved}'. Expected alphanumeric characters and hyphens only.`,
    );
    process.exit(2);
  }
  return resolved;
}

const DASHBOARD_ID = resolveDashboardId(process.argv);
const DASHBOARD_FILE = join(
  projectRoot,
  "examples",
  "observability",
  "datadog-dashboard.json",
);

if (!existsSync(DASHBOARD_FILE)) {
  console.error(`Error: Dashboard file not found: ${DASHBOARD_FILE}`);
  process.exit(1);
}

try {
  const dashboardJson = JSON.parse(readFileSync(DASHBOARD_FILE, "utf-8"));
  if (
    dashboardJson === null ||
    typeof dashboardJson !== "object" ||
    Array.isArray(dashboardJson) ||
    !Array.isArray(dashboardJson.widgets)
  ) {
    console.error(
      `Error: Dashboard file ${DASHBOARD_FILE} must be a JSON object with a widgets array.`,
    );
    process.exit(1);
  }
  if (dashboardJson.pause_auto_refresh === null) {
    console.error(
      `Error: Dashboard file ${DASHBOARD_FILE} must omit null 'pause_auto_refresh' to avoid live-vs-local drift.`,
    );
    process.exit(1);
  }
} catch (error) {
  console.error(
    `Error parsing dashboard file ${DASHBOARD_FILE}: ${error.message}`,
  );
  process.exit(1);
}

if (DASHBOARD_ID === "") {
  console.log("No dashboard ID configured — creating new dashboard...");
  try {
    const output = execFileSync(
      "pup",
      ["dashboards", "create", "--file", DASHBOARD_FILE, "-o", "json"],
      { encoding: "utf-8", windowsHide: true },
    );
    const parsed = JSON.parse(output);
    const newId = parsed.id ?? parsed.dash?.id ?? "UNKNOWN";
    console.log("✅ Dashboard created successfully!");
    console.log(`   Dashboard ID: ${newId}`);
    console.log(
      `\n   ➡ Export DD_DASHBOARD_ID="${newId}" (or pass as CLI arg) for future uploads.`,
    );
  } catch (error) {
    console.error(`Error creating dashboard: ${error.message}`);
    process.exit(1);
  }
} else {
  console.log(
    `Uploading dashboard ${DASHBOARD_ID} from ${DASHBOARD_FILE}...`,
  );
  try {
    execFileSync(
      "pup",
      ["dashboards", "update", DASHBOARD_ID, "--file", DASHBOARD_FILE, "-y"],
      { stdio: "inherit", windowsHide: true },
    );
    console.log(`✅ Dashboard ${DASHBOARD_ID} uploaded successfully.`);
  } catch (error) {
    console.error(`Error uploading dashboard: ${error.message}`);
    process.exit(1);
  }
}
