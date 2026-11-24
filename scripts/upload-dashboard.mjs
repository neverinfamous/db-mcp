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
import { existsSync } from "fs";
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
        "Usage: DD_DASHBOARD_ID=<id> node scripts/upload-dashboard.mjs [dashboard-id]",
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

if (!existsSync(DASHBOARD_FILE)) {
  console.error(`Error: Dashboard file not found: ${DASHBOARD_FILE}`);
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
