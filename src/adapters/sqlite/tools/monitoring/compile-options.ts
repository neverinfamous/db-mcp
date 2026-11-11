import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  PragmaCompileOptionsSchema,
  PragmaCompileOptionsValidationSchema,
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

/**
 * Get the compile-time options used to build SQLite
 */
export function createPragmaCompileOptionsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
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
        const input = PragmaCompileOptionsValidationSchema.parse(_params ?? {});

        const result = await adapter.executeReadQuery("PRAGMA compile_options");
        const rows = result.rows ?? [];
        const n = rows.length;
        let options: string[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (r !== null && typeof r === "object") {
            if ("compile_options" in r && typeof r["compile_options"] === "string") {
              options.push(r["compile_options"]);
            } else {
              // Fallback in case column name is unexpectedly different
              const vals = Object.values(r);
              if (vals.length > 0 && typeof vals[0] === "string") {
                options.push(vals[0]);
              }
            }
          }
        }

        // Apply filter if provided
        const rawFilter = input.filter?.trim();
        const unquotedRaw =
          rawFilter !== undefined ? unquoteIdentifier(rawFilter).trim() : "";
        if (rawFilter !== undefined && rawFilter !== "" && unquotedRaw !== "") {
          const filterCandidates = [rawFilter.toLowerCase()];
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

          options = options.filter((opt) => {
            if (typeof opt !== "string") return false;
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

        return {
          success: true,
          options,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
