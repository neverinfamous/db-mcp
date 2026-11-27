/**
 * Invariant: Every package listed in tsup.config.ts `external` must be
 * resolvable at runtime — i.e., listed in dependencies or optionalDependencies.
 *
 * This prevents the "works in dev, crashes in prod" class of bugs where
 * externalized packages are only available as transitive devDependencies
 * and get removed by `npm prune --omit=dev` in Docker builds.
 *
 * @see https://github.com/neverinfamous/db-mcp/issues/149
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

describe("Build externals consistency", () => {
  it("every tsup external must be in dependencies or optionalDependencies", () => {
    const tsupConfig = readFileSync(
      resolve(__dirname, "../tsup.config.ts"),
      "utf-8",
    );

    // Extract the external array from the config file
    const externalMatch = tsupConfig.match(/external:\s*\[([\s\S]*?)\]/);
    expect(
      externalMatch,
      "Could not find external array in tsup.config.ts",
    ).not.toBeNull();

    const externals = externalMatch![1]
      .split(",")
      .map((s) => s.trim().replace(/['"]/g, ""))
      .filter(Boolean);

    expect(externals.length).toBeGreaterThan(0);

    const pkgJson = JSON.parse(
      readFileSync(resolve(__dirname, "../package.json"), "utf-8"),
    ) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };

    const prodDeps = new Set([
      ...Object.keys(pkgJson.dependencies ?? {}),
      ...Object.keys(pkgJson.optionalDependencies ?? {}),
    ]);

    const missing = externals.filter((ext) => !prodDeps.has(ext));
    expect(
      missing,
      `These packages are externalized in tsup.config.ts but missing from ` +
        `dependencies/optionalDependencies: ${missing.join(", ")}. ` +
        `They will NOT be available at runtime after \`npm prune --omit=dev\`.`,
    ).toEqual([]);
  });

  it("every external package is actually imported in source code", () => {
    const tsupConfig = readFileSync(
      resolve(__dirname, "../tsup.config.ts"),
      "utf-8",
    );

    const externalMatch = tsupConfig.match(/external:\s*\[([\s\S]*?)\]/);
    expect(externalMatch).not.toBeNull();

    const externals = externalMatch![1]
      .split(",")
      .map((s) => s.trim().replace(/['"]/g, ""))
      .filter(Boolean);

    const srcRoot = resolve(__dirname, "../src");
    const srcFiles = collectSourceFiles(srcRoot);
    expect(srcFiles.length).toBeGreaterThan(0);

    const importedSpecifiers = new Set<string>();
    const specRe = /(?:from\s+["']|import\s*\(\s*["']|require\s*\(\s*["'])([^"']+)["']/g;
    for (const file of srcFiles) {
      const content = readFileSync(file, "utf-8");
      for (const match of content.matchAll(specRe)) {
        const spec = match[1];
        if (spec !== undefined && !spec.startsWith(".") && !spec.startsWith("node:")) {
          const pkg = spec.startsWith("@")
            ? spec.split("/").slice(0, 2).join("/")
            : (spec.split("/")[0] ?? spec);
          importedSpecifiers.add(pkg);
        }
      }
    }

    const unimported = externals.filter((ext) => !importedSpecifiers.has(ext));
    expect(
      unimported,
      `External packages not imported in src/: ${unimported.join(", ")}`,
    ).toEqual([]);
  });
});
