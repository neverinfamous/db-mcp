/**
 * Hybrid Search Tool
 *
 * Combines full-text search (FTS5) and vector similarity using
 * Reciprocal Rank Fusion (RRF).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  HybridSearchOutputSchema,
  HybridSearchSchema,
} from "../../schemas/text.js";
import { handleHybridSearch } from "./hybrid-search-helpers.js";

/**
 * Hybrid Search combining FTS and Vector similarity via RRF
 */
export function createHybridSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_hybrid_search",
    description:
      "Hybrid search combining full-text search and vector similarity using Reciprocal Rank Fusion (RRF).",
    group: "text",
    inputSchema: HybridSearchSchema,
    outputSchema: HybridSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Hybrid Search"),
    handler: (params: unknown, context: RequestContext) =>
      handleHybridSearch(adapter, params, context),
  };
}
