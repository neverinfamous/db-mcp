import { execSync } from "node:child_process";
import os from "node:os";

const ports = [3000, 3001];

console.log(`[cleanup] Checking for orphaned test servers on ports: ${ports.join(", ")}...`);

if (os.platform() === "win32") {
  try {
    const output = execSync("netstat -ano -p tcp").toString();
    const lines = output.split("\n");
    for (const port of ports) {
      for (const line of lines) {
        if (line.includes(`:${port}`) && line.includes("LISTENING")) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid) {
            console.log(`[cleanup] Killing orphaned process ${pid} on port ${port}...`);
            try {
              execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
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
      const cmd = `lsof -ti:${port} | xargs kill -9`;
      execSync(cmd, { stdio: "ignore" });
    } catch {
      // Ignore errors, port is likely free
    }
  }
}

console.log(`[cleanup] Port cleanup complete.`);

