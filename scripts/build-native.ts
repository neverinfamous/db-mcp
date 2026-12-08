import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface BuildNativeOptions {
  readonly projectRoot?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly force?: boolean;
  readonly unlinkFile?: (filePath: string) => void;
  readonly renameFile?: (oldPath: string, newPath: string) => void;
  readonly runNodeGypRebuild?: (projectRoot: string, env: NodeJS.ProcessEnv) => number;
  readonly log?: (message: string) => void;
}

export interface BuildNativeResult {
  readonly action: "skipped-non-win32" | "skipped-up-to-date" | "rebuilt";
  readonly parkedLockedAddon?: string;
}

const LOCK_ERROR_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const MIN_ADDON_SIZE_BYTES = 4096;

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const candidate = err.code;
    return typeof candidate === "string" ? candidate : undefined;
  }
  return undefined;
}

function hasValidPeHeader(filePath: string): boolean {
  const header = Buffer.alloc(2);
  const fd = openSync(filePath, "r");
  try {
    const bytesRead = readSync(fd, header, 0, 2, 0);
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a;
  } finally {
    closeSync(fd);
  }
}

function isAddonUpToDate(
  addonPath: string,
  bindingGypPath: string,
  sourceCcPath: string,
): boolean {
  if (
    !existsSync(addonPath) ||
    !existsSync(bindingGypPath) ||
    !existsSync(sourceCcPath)
  ) {
    return false;
  }
  try {
    const addonStat = statSync(addonPath);
    const bindingStat = statSync(bindingGypPath);
    const sourceStat = statSync(sourceCcPath);
    if (addonStat.size <= MIN_ADDON_SIZE_BYTES) {
      return false;
    }
    const newestSourceMtime = Math.max(bindingStat.mtimeMs, sourceStat.mtimeMs);
    if (addonStat.mtimeMs < newestSourceMtime) {
      return false;
    }
    return hasValidPeHeader(addonPath);
  } catch {
    return false;
  }
}

function cleanupStaleParkedAddons(
  parkedDir: string,
  unlinkFile: (filePath: string) => void,
): void {
  if (!existsSync(parkedDir)) {
    return;
  }
  try {
    for (const entry of readdirSync(parkedDir)) {
      if (!/^win32_dll\..*\.node$/.test(entry)) {
        continue;
      }
      try {
        unlinkFile(join(parkedDir, entry));
      } catch (err: unknown) {
        const code = getErrnoCode(err);
        if (code !== undefined && (LOCK_ERROR_CODES.has(code) || code === "ENOENT")) {
          continue;
        }
        process.stderr.write(
          `[build:native] Failed to remove stale parked addon ${entry}: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    }
    rmdirSync(parkedDir);
  } catch (err: unknown) {
    const code = getErrnoCode(err);
    if (
      code !== "ENOENT" &&
      code !== "ENOTEMPTY" &&
      code !== "EEXIST"
    ) {
      process.stderr.write(
        `[build:native] Failed to clean parked native directory: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }
}

function defaultRunNodeGypRebuild(
  projectRoot: string,
  env: NodeJS.ProcessEnv,
): number {
  const npmConfigNodeGyp = env["npm_config_node_gyp"];
  const result =
    typeof npmConfigNodeGyp === "string" &&
    npmConfigNodeGyp.length > 0 &&
    existsSync(npmConfigNodeGyp)
      ? spawnSync(process.execPath, [npmConfigNodeGyp, "rebuild"], {
          cwd: projectRoot,
          env,
          stdio: "inherit",
        })
      : spawnSync("node-gyp", ["rebuild"], {
          cwd: projectRoot,
          env,
          stdio: "inherit",
          shell: true,
        });

  if (result.error !== undefined) {
    throw result.error;
  }
  return result.status ?? 1;
}

/**
 * Build win32_dll.node safely on Windows, parking any memory-mapped binary
 * into .test-output/locked-native/ when an active Node process holds an EPERM lock.
 */
export function runBuildNative(options?: BuildNativeOptions): BuildNativeResult {
  const projectRoot =
    options?.projectRoot ??
    resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const force =
    options?.force ??
    (process.argv.includes("--force") ||
      env["FORCE_NATIVE_REBUILD"] === "1" ||
      env["FORCE_NATIVE_REBUILD"] === "true");
  const unlinkFile = options?.unlinkFile ?? unlinkSync;
  const renameFile = options?.renameFile ?? renameSync;
  const runRebuild = options?.runNodeGypRebuild ?? defaultRunNodeGypRebuild;
  const log = options?.log ?? ((msg: string) => process.stdout.write(`${msg}\n`));

  if (platform !== "win32") {
    log(`[build:native] Skipping win32_dll native addon on ${platform} (Windows-only target).`);
    return { action: "skipped-non-win32" };
  }

  const parkedDir = join(projectRoot, ".test-output", "locked-native");
  cleanupStaleParkedAddons(parkedDir, unlinkFile);

  const addonPath = join(projectRoot, "build", "Release", "win32_dll.node");
  const bindingGypPath = join(projectRoot, "binding.gyp");
  const sourceCcPath = join(
    projectRoot,
    "src",
    "adapters",
    "sqlite-native",
    "tools",
    "spatialite",
    "win32-dll.cc",
  );

  if (!force && isAddonUpToDate(addonPath, bindingGypPath, sourceCcPath)) {
    log("[build:native] build/Release/win32_dll.node is up to date (pass --force to rebuild).");
    return { action: "skipped-up-to-date" };
  }

  let parkedPath: string | undefined;
  if (existsSync(addonPath)) {
    try {
      unlinkFile(addonPath);
    } catch (err: unknown) {
      const code = getErrnoCode(err);
      if (code !== undefined && LOCK_ERROR_CODES.has(code)) {
        mkdirSync(parkedDir, { recursive: true });
        parkedPath = join(
          parkedDir,
          `win32_dll.${String(process.pid)}.${String(Date.now())}.node`,
        );
        renameFile(addonPath, parkedPath);
        log("[build:native] Parked locked win32_dll.node in .test-output/locked-native/ before rebuild.");
      } else if (code !== "ENOENT") {
        throw err;
      }
    }
  }

  const exitStatus = runRebuild(projectRoot, env);
  if (exitStatus !== 0) {
    throw new Error(`node-gyp rebuild failed with exit code ${String(exitStatus)}`);
  }

  return parkedPath !== undefined
    ? { action: "rebuilt", parkedLockedAddon: parkedPath }
    : { action: "rebuilt" };
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  (process.platform === "win32"
    ? pathToFileURL(resolve(invokedPath)).href.toLowerCase() ===
      import.meta.url.toLowerCase()
    : pathToFileURL(resolve(invokedPath)).href === import.meta.url)
) {
  try {
    runBuildNative();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[build:native] ${message}\n`);
    process.exitCode = 1;
  }
}
