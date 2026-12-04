import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runBuildNative } from "../../scripts/build-native.js";

function createTempFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "db-mcp-build-native-"));
  mkdirSync(join(root, "src", "adapters", "sqlite-native", "tools", "spatialite"), {
    recursive: true,
  });
  writeFileSync(join(root, "binding.gyp"), '{"targets":[]}\n');
  writeFileSync(
    join(root, "src", "adapters", "sqlite-native", "tools", "spatialite", "win32-dll.cc"),
    "// mock native source\n",
  );
  return root;
}

function writeFakeAddon(root: string, validPeHeader = true): string {
  const releaseDir = join(root, "build", "Release");
  mkdirSync(releaseDir, { recursive: true });
  const addonPath = join(releaseDir, "win32_dll.node");
  const payload = Buffer.alloc(8192, 0);
  if (validPeHeader) {
    payload[0] = 0x4d;
    payload[1] = 0x5a;
  }
  writeFileSync(addonPath, payload);
  return addonPath;
}

describe("scripts/build-native.ts", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips on non-Windows platforms without invoking node-gyp", () => {
    const root = createTempFixture();
    tempDirs.push(root);
    const rebuildSpy = vi.fn(() => 0);
    const logs: string[] = [];

    const result = runBuildNative({
      projectRoot: root,
      platform: "linux",
      env: {},
      force: false,
      runNodeGypRebuild: rebuildSpy,
      log: (msg) => logs.push(msg),
    });

    expect(result).toEqual({ action: "skipped-non-win32" });
    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(logs[0]).toContain("Skipping win32_dll native addon on linux");
  });

  it("skips when win32_dll.node is valid and newer than binding.gyp and win32-dll.cc", () => {
    const root = createTempFixture();
    tempDirs.push(root);
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(root, "binding.gyp"), past, past);
    utimesSync(
      join(root, "src", "adapters", "sqlite-native", "tools", "spatialite", "win32-dll.cc"),
      past,
      past,
    );
    writeFakeAddon(root, true);

    const rebuildSpy = vi.fn(() => 0);
    const logs: string[] = [];

    const result = runBuildNative({
      projectRoot: root,
      platform: "win32",
      env: {},
      force: false,
      runNodeGypRebuild: rebuildSpy,
      log: (msg) => logs.push(msg),
    });

    expect(result).toEqual({ action: "skipped-up-to-date" });
    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(logs[0]).toContain("up to date");
  });

  it("rebuilds when win32-dll.cc is newer than win32_dll.node", () => {
    const root = createTempFixture();
    tempDirs.push(root);
    const addonPath = writeFakeAddon(root, true);
    const past = new Date(Date.now() - 60_000);
    utimesSync(addonPath, past, past);
    const future = new Date(Date.now() + 10_000);
    utimesSync(
      join(root, "src", "adapters", "sqlite-native", "tools", "spatialite", "win32-dll.cc"),
      future,
      future,
    );

    const rebuildSpy = vi.fn(() => 0);
    const result = runBuildNative({
      projectRoot: root,
      platform: "win32",
      env: {},
      force: false,
      runNodeGypRebuild: rebuildSpy,
      log: () => undefined,
    });

    expect(result).toEqual({ action: "rebuilt" });
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect(existsSync(addonPath)).toBe(false);
  });

  it("rebuilds when win32_dll.node lacks a valid PE MZ header", () => {
    const root = createTempFixture();
    tempDirs.push(root);
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(root, "binding.gyp"), past, past);
    utimesSync(
      join(root, "src", "adapters", "sqlite-native", "tools", "spatialite", "win32-dll.cc"),
      past,
      past,
    );
    writeFakeAddon(root, false);

    const rebuildSpy = vi.fn(() => 0);
    const result = runBuildNative({
      projectRoot: root,
      platform: "win32",
      env: {},
      force: false,
      runNodeGypRebuild: rebuildSpy,
      log: () => undefined,
    });

    expect(result).toEqual({ action: "rebuilt" });
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
  });

  it("parks locked win32_dll.node on EPERM when force rebuild is requested and cleans stale locks", () => {
    const root = createTempFixture();
    tempDirs.push(root);
    const addonPath = writeFakeAddon(root, true);
    const parkedDir = join(root, ".test-output", "locked-native");
    mkdirSync(parkedDir, { recursive: true });
    const staleUnlocked = join(parkedDir, "win32_dll.123.456.node");
    writeFileSync(staleUnlocked, "stale");

    const rebuildSpy = vi.fn(() => 0);
    const logs: string[] = [];

    const result = runBuildNative({
      projectRoot: root,
      platform: "win32",
      env: {},
      force: true,
      unlinkFile: (target) => {
        if (target === addonPath) {
          throw Object.assign(new Error("EPERM: operation not permitted"), {
            code: "EPERM",
          });
        }
        rmSync(target);
      },
      runNodeGypRebuild: rebuildSpy,
      log: (msg) => logs.push(msg),
    });

    expect(result.action).toBe("rebuilt");
    expect(result.parkedLockedAddon).toBeDefined();
    expect(existsSync(addonPath)).toBe(false);
    expect(existsSync(staleUnlocked)).toBe(false);
    expect(readdirSync(parkedDir)).toHaveLength(1);
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect(logs.some((line) => line.includes("Parked locked win32_dll.node"))).toBe(true);
  });

  it("throws when node-gyp rebuild exits non-zero", () => {
    const root = createTempFixture();
    tempDirs.push(root);

    expect(() =>
      runBuildNative({
        projectRoot: root,
        platform: "win32",
        env: {},
        force: false,
        runNodeGypRebuild: () => 2,
        log: () => undefined,
      }),
    ).toThrow("node-gyp rebuild failed with exit code 2");
  });
});
