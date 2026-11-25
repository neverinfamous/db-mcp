import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export type CommitRunner =
  | { readonly kind: "tsx"; readonly cli: string; readonly script: string }
  | { readonly kind: "bun"; readonly script: string };

export type ExecRunner = (
  cmd: string,
  args: readonly string[],
  cwd: string,
) => void;

function isRegularFile(filePath: string): boolean {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  return st !== undefined && !st.isSymbolicLink() && st.isFile();
}

/**
 * Resolve commit wrapper path-neutrally across local `scripts/commit.ts`,
 * local `.agents/scripts/commit.ts`, or sibling `.agents/scripts/commit.ts`.
 */
export function resolveCommitRunner(rootDir: string): CommitRunner | null {
  const localScriptsCommit = path.join(rootDir, "scripts", "commit.ts");
  const tsxCli = path.join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
  if (isRegularFile(localScriptsCommit) && isRegularFile(tsxCli)) {
    return { kind: "tsx", cli: tsxCli, script: localScriptsCommit };
  }

  const localAgentsCommit = path.join(rootDir, ".agents", "scripts", "commit.ts");
  if (isRegularFile(localAgentsCommit)) {
    return { kind: "bun", script: localAgentsCommit };
  }

  const parentDir = path.dirname(rootDir);
  try {
    const siblings = fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((entry) => !entry.isSymbolicLink() && entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const sibling of siblings) {
      const candidate = path.join(parentDir, sibling, ".agents", "scripts", "commit.ts");
      if (isRegularFile(candidate)) {
        return { kind: "bun", script: candidate };
      }
    }
  } catch {
    // Ignore unreadable parent directory and fall back to standard git commit
  }

  return null;
}

function defaultExecRunner(cmd: string, args: readonly string[], cwd: string): void {
  execFileSync(cmd, [...args], {
    stdio: ["ignore", "inherit", "inherit"],
    cwd,
    windowsHide: true,
  });
}

export function commitUpdatedBadges(
  rootDir: string,
  updatedFiles: readonly string[],
  execFn: ExecRunner = defaultExecRunner,
): boolean {
  if (updatedFiles.length === 0) return true;

  console.log(`\nAuto-committing badge updates for: ${updatedFiles.join(", ")}`);
  const runner = resolveCommitRunner(rootDir);
  const sharedCommitArgs = [
    "--cwd",
    rootDir,
    "--msg",
    "chore(docs): update test badges",
    "--impact",
    "0.1",
    "--confidence",
    "1.0",
    "--validation",
    "none",
    "--no-history",
    ...updatedFiles.flatMap((f) => ["--add", f]),
  ];

  try {
    if (runner?.kind === "tsx") {
      execFn(process.execPath, [runner.cli, runner.script, ...sharedCommitArgs], rootDir);
    } else if (runner?.kind === "bun") {
      execFn("bun", [runner.script, ...sharedCommitArgs], rootDir);
    } else {
      execFn(
        "git",
        ["commit", "-m", "chore(docs): update test badges", "--", ...updatedFiles],
        rootDir,
      );
    }
    console.log("Successfully auto-committed badge updates.");
    return true;
  } catch (err: unknown) {
    console.error(
      "Failed to auto-commit badge updates:",
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}
