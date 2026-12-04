/**
 * Bundled SEP-2640 agent skills.
 *
 * [BOUNDARY] Skills are static Markdown (plus vendored helper scripts that the
 * server never executes) served read-only via `skills/list`, `skills/get`, and
 * `skill://` resource reads. Auth and OAuth scope gating live in `patches.ts`
 * and `transports/http/oauth.ts`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { logger } from "../utils/logger/index.js";

/**
 * Resolves the bundled `skills/` directory relative to this module,
 * supporting both source (`src/server/`) and compiled (`dist/`) layouts.
 */
export function resolveBundledSkillsDir(
  startDir: string = import.meta.dirname,
): string | undefined {
  let dir = startDir;
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(dir, "skills");
    if (fs.existsSync(path.join(candidate, "sqlite", "SKILL.md"))) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * Loads the bundled SEP-2640 skill catalog from disk.
 * Returns undefined (never throws) when the directory is missing or unreadable.
 */
export async function loadBundledSkillCatalog(
  skillsDirOverride?: string,
): Promise<SkillCatalog | undefined> {
  const skillsDir = skillsDirOverride ?? resolveBundledSkillsDir();
  if (skillsDir === undefined) {
    logger.warning(
      "Bundled skills directory not found; skills are not served over MCP",
      { module: "SERVER" },
    );
    return undefined;
  }
  try {
    return await loadSkills(skillsDir, {
      onWarning: (warning) => {
        logger.warning(
          `Bundled skill catalog warning (${warning.path}): ${warning.message}`,
          { module: "SERVER" },
        );
      },
    });
  } catch (error: unknown) {
    logger.warning("Failed to load bundled skill catalog", {
      module: "SERVER",
      path: skillsDir,
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return undefined;
  }
}
