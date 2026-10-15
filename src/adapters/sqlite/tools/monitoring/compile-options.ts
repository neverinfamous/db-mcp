import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  PragmaCompileOptionsSchema,
  PragmaCompileOptionsOutputSchema,
} from "../../schemas/monitoring.js";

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
        const input = PragmaCompileOptionsSchema.parse(_params);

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
        if (rawFilter !== undefined && rawFilter !== "") {
          const filterLower = rawFilter.toLowerCase();
          const withoutWildcardBounds = filterLower
            .replace(/^%+/, "")
            .replace(/%+$/, "");
          const strippedFilter =
            withoutWildcardBounds.startsWith("sqlite_") &&
            withoutWildcardBounds.length > 7
              ? withoutWildcardBounds.slice(7)
              : withoutWildcardBounds;
          options = options.filter((opt) => {
            if (typeof opt !== "string") return false;
            const optLower = opt.toLowerCase();
            return (
              optLower.includes(filterLower) ||
              (strippedFilter !== "" && optLower.includes(strippedFilter))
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
