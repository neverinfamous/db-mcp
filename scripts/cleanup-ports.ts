import { execFileSync } from "node:child_process";
import os from "node:os";

const ports = [3000, 3001, 3015];

console.log(`[cleanup] Checking for orphaned test servers on ports: ${ports.join(", ")}...`);

if (os.platform() === "win32") {
  try {
    const output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf-8",
      windowsHide: true,
    });
    const lines = output.split("\n");
    for (const port of ports) {
      for (const line of lines) {
        if (line.includes(`:${port}`) && line.includes("LISTENING")) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && /^[1-9]\d*$/.test(pid)) {
            console.log(`[cleanup] Killing orphaned process ${pid} on port ${port}...`);
            try {
              execFileSync("taskkill", ["/F", "/PID", pid], {
                stdio: "ignore",
                windowsHide: true,
              });
            } catch {
              // Process might have already terminated
            }
          }
        }
      }
    }
  } catch {
    // Ignore errors
  }
} else {
  for (const port of ports) {
    try {
      const output = execFileSync("lsof", [`-ti:${port}`], {
        encoding: "utf-8",
      });
      for (const rawPid of output.split(/\s+/)) {
        if (/^[1-9]\d*$/.test(rawPid)) {
          try {
            process.kill(Number(rawPid), "SIGKILL");
          } catch {
            // Process might have already terminated
          }
        }
      }
    } catch {
      // Ignore errors, port is likely free
    }
  }
}

console.log(`[cleanup] Port cleanup complete.`);

