import { execSync } from "node:child_process";
import os from "node:os";

const ports = [3000, 3001];

console.log(`[cleanup] Checking for orphaned test servers on ports: ${ports.join(", ")}...`);

for (const port of ports) {
  try {
    if (os.platform() === "win32") {
      const output = execSync(`netstat -ano | findstr :${port}`).toString();
      const lines = output.split('\n');
      for (const line of lines) {
        if (line.includes(`:${port}`) && line.includes('LISTENING')) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid) {
            console.log(`[cleanup] Killing orphaned process ${pid} on port ${port}...`);
            try {
                execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
            } catch (e) {
                // Process might have already terminated
            }
          }
        }
      }
    } else {
      const cmd = `lsof -ti:${port} | xargs kill -9`;
      execSync(cmd, { stdio: "ignore" });
    }
  } catch (e) {
    // Ignore errors, port is likely free
  }
}

console.log(`[cleanup] Port cleanup complete.`);

