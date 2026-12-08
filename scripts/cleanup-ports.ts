import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

interface ProcessRow {
  pid: number;
  commandLine: string;
}

/**
 * Match only db-mcp Playwright E2E HTTP servers, never unrelated dev servers
 * on port 3000 or live stdio MCP servers.
 */
export function isOrphanedDbMcpE2eServer(commandLine: string): boolean {
  const normalized = commandLine.replace(/\\/g, "/").toLowerCase();
  const isCliHttpServer =
    normalized.includes("dist/cli.js") &&
    normalized.includes("--transport") &&
    normalized.includes("http");
  if (!isCliHttpServer) return false;
  return (
    normalized.includes("e2e-test.db") ||
    normalized.includes("e2e-native-test.db") ||
    normalized.includes("e2e-auth-test.db") ||
    normalized.includes(".test-output/empty-config.json")
  );
}

async function listWindowsNodeProcesses(): Promise<ProcessRow[]> {
  const script =
    "$p = Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -Property ProcessId,CommandLine; " +
    "if ($p) { $p | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress }";
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf-8",
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 5 * 1024 * 1024,
    },
  );
  const trimmed = stdout.trim();
  if (trimmed === "") return [];

  const parsed: unknown = JSON.parse(trimmed);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const rows: ProcessRow[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const pidVal: unknown = "ProcessId" in item ? item.ProcessId : undefined;
    const cmdVal: unknown = "CommandLine" in item ? item.CommandLine : undefined;
    if (
      typeof pidVal === "number" &&
      Number.isSafeInteger(pidVal) &&
      typeof cmdVal === "string"
    ) {
      rows.push({ pid: pidVal, commandLine: cmdVal });
    }
  }
  return rows;
}

async function listPosixNodeProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,args="], {
    encoding: "utf-8",
    timeout: 10_000,
    maxBuffer: 5 * 1024 * 1024,
  });
  const rows: ProcessRow[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*([1-9]\d*)\s+(.+)$/.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const commandLine = match[2] ?? "";
    if (Number.isSafeInteger(pid) && /\bnode\b/i.test(commandLine)) {
      rows.push({ pid, commandLine });
    }
  }
  return rows;
}

async function terminatePid(pid: number): Promise<void> {
  if (process.platform === "win32") {
    try {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 5_000,
      });
    } catch {
      // Process might have already terminated
    }
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process might have already terminated
  }
}

export async function cleanupDbMcpE2eServers(verbose = false): Promise<number> {
  if (verbose) {
    console.log("[cleanup] Checking for orphaned db-mcp E2E HTTP servers...");
  }

  let rows: ProcessRow[];
  try {
    rows =
      process.platform === "win32"
        ? await listWindowsNodeProcesses()
        : await listPosixNodeProcesses();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[cleanup] Unable to list node processes: ${message}`);
    return 0;
  }

  const excluded = new Set<number>([process.pid, process.ppid]);
  const targets = rows.filter(
    (row) => !excluded.has(row.pid) && isOrphanedDbMcpE2eServer(row.commandLine),
  );

  if (targets.length > 0) {
    if (verbose) {
      console.log(
        `[cleanup] Terminating ${String(targets.length)} orphaned db-mcp E2E server(s): ${targets.map((t) => t.pid).join(", ")}`,
      );
    }
    await Promise.allSettled(targets.map((target) => terminatePid(target.pid)));
  }

  if (verbose) {
    console.log("[cleanup] E2E server cleanup complete.");
  }
  return targets.length;
}

const isDirectRun = (() => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const a = pathToFileURL(resolve(entry)).href;
  const b = import.meta.url;
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
})();

if (isDirectRun) {
  await cleanupDbMcpE2eServers(true);
}
