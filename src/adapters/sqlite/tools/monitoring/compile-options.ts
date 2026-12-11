import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { defineTool } from "../../../registration/define-tool.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  PragmaCompileOptionsSchema,
  PragmaCompileOptionsValidationSchema,
  PragmaCompileOptionsCodeModeValidationSchema,
  PragmaCompileOptionsOutputSchema,
} from "../../schemas/monitoring.js";

function matchesWildcardSubstrings(target: string, segments: string[]): boolean {
  let pos = 0;
  for (const seg of segments) {
    const idx = target.indexOf(seg, pos);
    if (idx === -1) return false;
    pos = idx + seg.length;
  }
  return true;
}

function extractCompileOptionRows(
  rows: Record<string, unknown>[],
): string[] {
  const options: string[] = [];
  for (const r of rows) {
    if ("compile_options" in r && typeof r["compile_options"] === "string") {
      options.push(r["compile_options"]);
    } else if (
      "compile_option" in r &&
      typeof r["compile_option"] === "string"
    ) {
      options.push(r["compile_option"]);
    } else {
      // Fallback in case column name is unexpectedly different
      const firstStr = Object.values(r).find(
        (v): v is string => typeof v === "string",
      );
      if (firstStr !== undefined) {
        options.push(firstStr);
      }
    }
  }
  return options;
}

function buildCompileOptionMatchers(
  rawFilter: string,
  isCodeMode: boolean,
): string[][] | null {
  const trimmed = rawFilter.trim();
  if (trimmed === "") {
    return null;
  }

  if (!isCodeMode) {
    const segments = trimmed
      .toLowerCase()
      .split(/[%*]+/)
      .filter((seg) => seg.length > 0);
    return [segments];
  }

  const unquotedRaw = unquoteIdentifier(trimmed).trim();
  if (unquotedRaw === "") {
    return null;
  }

  const filterCandidates = [trimmed.toLowerCase()];
  const unquoted = unquotedRaw.toLowerCase();
  if (!filterCandidates.includes(unquoted)) {
    filterCandidates.push(unquoted);
  }

  for (const cand of [...filterCandidates]) {
    const stripped = cand.replace(/^sqlite_+/i, "").trim();
    if (stripped !== "" && !filterCandidates.includes(stripped)) {
      filterCandidates.push(stripped);
    }
  }

  const segmentMatchers: string[][] = [];
  for (const cand of filterCandidates) {
    const segments = cand.split(/[%*]+/).filter((seg) => seg.length > 0);
    segmentMatchers.push(segments);
    if (segments.some((s) => /^sqlite_+/i.test(s))) {
      const strippedSegments = segments
        .map((s) => s.replace(/^sqlite_+/i, ""))
        .filter((s) => s.length > 0);
      if (strippedSegments.length > 0) {
        segmentMatchers.push(strippedSegments);
      }
    }
  }
  return segmentMatchers;
}

/**
 * Get the compile-time options used to build SQLite
 */
export function createPragmaCompileOptionsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return defineTool({
    name: "sqlite_pragma_compile_options",
    description:
      "Get the compile-time options used to build SQLite. Use the filter parameter to reduce output (~50+ options by default).",
    group: "monitoring",
    inputSchema: PragmaCompileOptionsSchema,
    outputSchema: PragmaCompileOptionsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Compile Options"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        // [INVARIANT]: Gate Map/Set/Array/alias/quote/multi-underscore coercions behind
        // context.isCodeMode === true so direct MCP calls validate literal inputs deterministically.
        const input = isCodeMode
          ? PragmaCompileOptionsCodeModeValidationSchema.parse(_params)
          : PragmaCompileOptionsValidationSchema.parse(_params);

        const result = await adapter.executeReadQuery("PRAGMA compile_options");
        let options = extractCompileOptionRows(result.rows ?? []);

        if (input.filter !== undefined) {
          const segmentMatchers = buildCompileOptionMatchers(
            input.filter,
            isCodeMode,
          );
          if (segmentMatchers !== null) {
            options = options.filter((opt) => {
              const optLower = opt.toLowerCase();
              const prefixedOptLower = optLower.startsWith("sqlite_")
                ? optLower
                : `sqlite_${optLower}`;
              return segmentMatchers.some(
                (segments) =>
                  matchesWildcardSubstrings(optLower, segments) ||
                  matchesWildcardSubstrings(prefixedOptLower, segments),
              );
            });
          }
        }

        return {
          success: true,
          options,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  });
}
