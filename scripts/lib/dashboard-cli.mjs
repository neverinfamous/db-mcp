const DASHBOARD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*$/;

/**
 * Parse and validate a Datadog dashboard ID from CLI args or `DD_DASHBOARD_ID`.
 * @param {readonly string[]} argv
 * @param {string} scriptName
 * @returns {{ kind: "help"; message: string } | { kind: "error"; message: string; exitCode: number } | { kind: "ok"; id: string }}
 */
export function resolveDashboardId(argv, scriptName) {
  const args = argv.slice(2);
  let cliId = "";
  let idProvided = false;
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfOptions && (arg === "--help" || arg === "-h")) {
      return {
        kind: "help",
        message: `Usage: DD_DASHBOARD_ID=<id> node scripts/${scriptName} [--id <dashboard-id> | <dashboard-id>]`,
      };
    }
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg === "--id") {
      if (idProvided) {
        return { kind: "error", message: "Error: Duplicate dashboard ID argument", exitCode: 2 };
      }
      const next = args[i + 1];
      if (next === undefined || next.trim() === "") {
        return { kind: "error", message: "Error: Missing non-empty value for --id", exitCode: 2 };
      }
      idProvided = true;
      cliId = next.trim();
      i++;
      continue;
    }
    if (!endOfOptions && arg.startsWith("--id=")) {
      if (idProvided) {
        return { kind: "error", message: "Error: Duplicate dashboard ID argument", exitCode: 2 };
      }
      const val = arg.slice("--id=".length).trim();
      if (val === "") {
        return { kind: "error", message: "Error: --id cannot be empty", exitCode: 2 };
      }
      idProvided = true;
      cliId = val;
      continue;
    }
    if (endOfOptions || !arg.startsWith("-")) {
      if (idProvided) {
        return { kind: "error", message: `Error: Unexpected extra argument '${arg}'`, exitCode: 2 };
      }
      const val = arg.trim();
      if (val === "") {
        return { kind: "error", message: "Error: Dashboard ID argument cannot be empty", exitCode: 2 };
      }
      idProvided = true;
      cliId = val;
      continue;
    }
    return { kind: "error", message: `Error: Unknown option '${arg}'`, exitCode: 2 };
  }
  const resolved = cliId || (process.env["DD_DASHBOARD_ID"] ?? "").trim();
  if (resolved !== "" && !DASHBOARD_ID_RE.test(resolved)) {
    return {
      kind: "error",
      message: `Error: Invalid dashboard ID '${resolved}'. Expected alphanumeric characters and hyphens only.`,
      exitCode: 2,
    };
  }
  return { kind: "ok", id: resolved };
}
