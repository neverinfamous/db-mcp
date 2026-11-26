/**
 * Bundled Agent Skills Hygiene Tests
 *
 * Verifies that packaged skills under `skills/sqlite` and `skills/opentelemetry`
 * conform to `agentskills.io` frontmatter standards, length budgets (< 500 lines),
 * negative trigger requirements, path neutrality, and `package.json` packaging.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteAdapter } from "../src/adapters/sqlite/sqlite-adapter.js";
import { createNativeSqliteAdapter } from "../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { getToolGroup } from "../src/filtering/tool-filter.js";

const BUNDLED_SKILLS = ["sqlite", "opentelemetry"] as const;
const DOC_FILES_WITH_CLI_FLAGS = [
  "README.md",
  "DOCKER_README.md",
  "SECURITY.md",
] as const;
const EXTERNAL_TOOL_FLAGS = new Set([
  "--rm",
  "--cpus",
  "--memory",
  "--cap-drop",
  "--security-opt",
  "--read-only",
  "--exit-code",
  "--prod",
  "--frozen-lockfile",
]);
const ROOT_DIR = resolve(import.meta.dirname, "..");

function parseFrontmatter(content: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new Error("Missing valid YAML frontmatter delimited by ---");
  }
  const rawYaml = match[1];
  const body = match[2];
  const nameMatch = /^name:\s*(.+)$/m.exec(rawYaml);
  const descMatch = /^description:\s*(.+)$/m.exec(rawYaml);
  const metaMatch = /^metadata:\s*$/m.exec(rawYaml);
  return {
    frontmatter: {
      name: nameMatch?.[1]?.trim(),
      description: descMatch?.[1]?.trim(),
      hasMetadata: metaMatch !== null,
    },
    body,
  };
}

function extractCliFlagSpans(markdown: string): string[] {
  const spans: string[] = [];
  const withoutFences = markdown.replace(/```[^\n]*\r?\n([\s\S]*?)```/g, (_m, body: string) => {
    spans.push(body);
    return "\n";
  });
  for (const span of withoutFences.matchAll(/`([^`]+)`/g)) {
    if (span[1] !== undefined) {
      spans.push(span[1]);
    }
  }
  return spans;
}

function extractRegisteredFlagsFromSource(src: string): string[] {
  const flags: string[] = [];
  for (const optMatch of src.matchAll(/\.(?:option|requiredOption)\(\s*["']([^"']+)["']/g)) {
    const spec = optMatch[1];
    if (spec === undefined) continue;
    for (const flagMatch of spec.matchAll(/--([a-z0-9-]+)/g)) {
      flags.push(`--${flagMatch[1]}`);
    }
  }
  return flags;
}

describe("Bundled Skills (skills/sqlite, skills/opentelemetry)", () => {
  it("package.json files array explicitly packages bundled skills without exposing skills/datadog", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(ROOT_DIR, "package.json"), "utf8"),
    ) as { files?: string[] };

    expect(pkg.files).toBeDefined();
    expect(pkg.files).toContain("dist");
    expect(pkg.files).toContain("skills/sqlite");
    expect(pkg.files).toContain("skills/opentelemetry");
    expect(pkg.files).not.toContain("skills");
    expect(pkg.files).not.toContain("skills/");
    expect(pkg.files).not.toContain("skills/datadog");
  });

  for (const skillName of BUNDLED_SKILLS) {
    describe(`skills/${skillName}/SKILL.md`, () => {
      const skillDir = resolve(ROOT_DIR, "skills", skillName);
      const skillPath = resolve(skillDir, "SKILL.md");
      const content = readFileSync(skillPath, "utf8");
      const lines = content.split(/\r?\n/);

      const collectSkillMarkdownFiles = (): string[] => {
        const files = [skillPath];
        const refsDir = resolve(skillDir, "references");
        if (!existsSync(refsDir)) return files;
        const walk = (dir: string): void => {
          for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
            a.name.localeCompare(b.name),
          )) {
            const fullPath = resolve(dir, entry.name);
            if (entry.isDirectory()) {
              walk(fullPath);
            } else if (entry.isFile() && entry.name.endsWith(".md")) {
              files.push(fullPath);
            }
          }
        };
        walk(refsDir);
        return files;
      };

      it("has valid agentskills.io frontmatter with negative triggers and metadata", () => {
        const { frontmatter } = parseFrontmatter(content);
        expect(frontmatter["name"]).toBe(skillName);

        const desc = frontmatter["description"];
        expect(typeof desc).toBe("string");
        const descStr = String(desc);
        expect(descStr.length).toBeGreaterThan(40);
        expect(descStr.length).toBeLessThanOrEqual(1024);
        expect(descStr).toMatch(/Do NOT\b/);
        expect(frontmatter["hasMetadata"]).toBe(true);
      });

      it("stays well below 500 lines and avoids hardcoded host paths", () => {
        expect(lines.length).toBeLessThan(500);
        for (const mdPath of collectSkillMarkdownFiles()) {
          const mdContent = readFileSync(mdPath, "utf8");
          expect(mdContent, `${mdPath} leaked Windows user path`).not.toMatch(/C:[\\/]+Users[\\/]/i);
          expect(mdContent, `${mdPath} leaked Linux home path`).not.toMatch(/\/home\/[^/\s]+/i);
          expect(mdContent, `${mdPath} leaked macOS user path`).not.toMatch(/\/Users\/[^/\s]+/i);
          expect(mdContent, `${mdPath} leaked WSL mount path`).not.toMatch(/\/mnt\/[a-z]\//i);
          expect(mdContent, `${mdPath} leaked RFC1918 IP`).not.toMatch(
            /\b(?:192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)\b/,
          );
        }
      });

      it("documents only real CLI flags registered in src/cli/commands/start.ts and src/cli/index.ts", () => {
        const startCmdSrc = readFileSync(
          resolve(ROOT_DIR, "src/cli/commands/start.ts"),
          "utf8",
        );
        const cliIndexSrc = readFileSync(
          resolve(ROOT_DIR, "src/cli/index.ts"),
          "utf8",
        );
        const registeredFlags = new Set([
          "--help",
          "--version",
          ...extractRegisteredFlagsFromSource(startCmdSrc),
          ...extractRegisteredFlagsFromSource(cliIndexSrc),
        ]);
        for (const mdPath of collectSkillMarkdownFiles()) {
          const mdContent = readFileSync(mdPath, "utf8");
          const mentionedFlags = new Set<string>();
          for (const spanText of extractCliFlagSpans(mdContent)) {
            for (const flagMatch of spanText.matchAll(/(?:^|[\s,"'\[])(--[a-z][a-z0-9-]*)/g)) {
              if (flagMatch[1] !== undefined) {
                mentionedFlags.add(flagMatch[1]);
              }
            }
          }
          for (const flag of mentionedFlags) {
            expect(
              registeredFlags.has(flag),
              `Unrecognized CLI flag '${flag}' referenced in ${mdPath}`,
            ).toBe(true);
          }
        }
      });
    });
  }

  it("documents sqlite://metrics mimeType as text/yaml in skills/opentelemetry/SKILL.md", () => {
    const otelSkill = readFileSync(
      resolve(ROOT_DIR, "skills/opentelemetry/SKILL.md"),
      "utf8",
    );
    expect(otelSkill).toContain("sqlite://metrics");
    expect(otelSkill).toContain("text/yaml");
    expect(otelSkill).not.toContain("application/yaml");
  });

  it("keeps DOCKER_README.md under Docker Hub's 25,000-character limit", () => {
    const dockerReadme = readFileSync(
      resolve(ROOT_DIR, "DOCKER_README.md"),
      "utf8",
    );
    expect(dockerReadme.length).toBeLessThan(25_000);
  });

  it("documents only registered CLI flags across README.md, DOCKER_README.md, and SECURITY.md", () => {
    const commandsDir = resolve(ROOT_DIR, "src/cli/commands");
    const registeredFlags = new Set<string>([
      "--help",
      "--version",
      ...extractRegisteredFlagsFromSource(
        readFileSync(resolve(ROOT_DIR, "src/cli/index.ts"), "utf8"),
      ),
    ]);
    for (const file of readdirSync(commandsDir)) {
      if (!file.endsWith(".ts")) continue;
      const src = readFileSync(resolve(commandsDir, file), "utf8");
      for (const flag of extractRegisteredFlagsFromSource(src)) {
        registeredFlags.add(flag);
      }
    }

    for (const docFile of DOC_FILES_WITH_CLI_FLAGS) {
      const content = readFileSync(resolve(ROOT_DIR, docFile), "utf8");
      for (const spanText of extractCliFlagSpans(content)) {
        for (const flagMatch of spanText.matchAll(
          /(?:^|[\s,"'\[])(--[a-z][a-z0-9-]*)/g,
        )) {
          const flag = flagMatch[1];
          if (flag === undefined || EXTERNAL_TOOL_FLAGS.has(flag)) continue;
          expect(
            registeredFlags.has(flag),
            `Unrecognized CLI flag '${flag}' referenced in ${docFile}`,
          ).toBe(true);
        }
      }
    }
  });

  it("avoids hardcoded host paths and RFC1918 IPs in examples/observability/**", () => {
    const obsDir = resolve(ROOT_DIR, "examples", "observability");
    const collectFiles = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const fullPath = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...collectFiles(fullPath));
        } else if (entry.isFile()) {
          files.push(fullPath);
        }
      }
      return files;
    };

    for (const filePath of collectFiles(obsDir)) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `${filePath} leaked Windows user path`).not.toMatch(/C:[\\/]+Users[\\/]/i);
      expect(content, `${filePath} leaked Linux home path`).not.toMatch(/\/home\/[^/\s]+/i);
      expect(content, `${filePath} leaked macOS user path`).not.toMatch(/\/Users\/[^/\s]+/i);
      expect(content, `${filePath} leaked WSL mount path`).not.toMatch(/\/mnt\/[a-z]\//i);
      expect(content, `${filePath} leaked RFC1918 IP`).not.toMatch(
        /\b(?:192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)\b/,
      );
    }
  });

  it("maintains live Native (178 adapter / 188 MCP) and WASM (158 adapter / 168 MCP) tool parity with getToolGroup()", async () => {
    const wasmAdapter = createSqliteAdapter();
    const nativeAdapter = createNativeSqliteAdapter();
    let wasmConnected = false;
    let nativeConnected = false;
    try {
      await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
      wasmConnected = true;
      await nativeAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
      nativeConnected = true;

      const wasmTools = wasmAdapter.getToolDefinitions();
      const nativeTools = nativeAdapter.getToolDefinitions();

      expect(wasmTools).toHaveLength(158);
      expect(nativeTools).toHaveLength(178);
      expect(new Set(wasmTools.map((t) => t.name)).size).toBe(158);
      expect(new Set(nativeTools.map((t) => t.name)).size).toBe(178);

      for (const tool of [...wasmTools, ...nativeTools]) {
        const baseName = tool.name.startsWith("sqlite_")
          ? tool.name.slice(7)
          : tool.name;
        expect(
          getToolGroup(baseName),
          `Live tool '${tool.name}' missing from getToolGroup()`,
        ).toBeDefined();
      }
    } finally {
      await Promise.allSettled([
        wasmConnected ? wasmAdapter.disconnect() : Promise.resolve(),
        nativeConnected ? nativeAdapter.disconnect() : Promise.resolve(),
      ]);
    }
  });
});
