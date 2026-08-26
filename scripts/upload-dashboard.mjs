/**
 * db-mcp — Upload Datadog Dashboard
 *
 * Uploads the Datadog dashboard JSON to Datadog via the `pup` CLI.
 * On first run (no ID configured), creates a new dashboard and prints
 * the assigned ID for you to save in this file.
 *
 * Usage:
 *   node scripts/upload-dashboard.mjs
 *
 * Prerequisites:
 *   - `pup` CLI installed and authenticated (DD_API_KEY set)
 *   - Dashboard JSON at examples/observability/datadog-dashboard.json
 */

import { execSync } from "child_process";
import { existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

// ── Dashboard config ──
// After first `pup dashboards create`, paste the returned ID here:
const DASHBOARD_ID = "n8p-2aq-fwf";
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
    const output = execSync(
      `pup dashboards create --file "${DASHBOARD_FILE}" -o json`,
      { encoding: "utf-8" },
    );
    // Extract the dashboard ID from the JSON response
    const parsed = JSON.parse(output);
    const newId = parsed.id ?? parsed.dash?.id ?? "UNKNOWN";
    console.log(`✅ Dashboard created successfully!`);
    console.log(`   Dashboard ID: ${newId}`);
    console.log(
      `\n   ➡ Update DASHBOARD_ID in this script to "${newId}" for future uploads.`,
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
    execSync(
      `pup dashboards update ${DASHBOARD_ID} --file "${DASHBOARD_FILE}" -y`,
      { stdio: "inherit" },
    );
    console.log(`✅ Dashboard ${DASHBOARD_ID} uploaded successfully.`);
  } catch (error) {
    console.error(`Error uploading dashboard: ${error.message}`);
    process.exit(1);
  }
}
