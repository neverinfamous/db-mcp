/**
 * db-mcp - Typed Adapter Tool Helper
 *
 * Incremental opt-in helper that enforces compile-time `outputSchema`
 * conformance on database adapter tool handlers via MCP SDK 2.5's
 * `ToolStructuredContent<TOutput>`, while preserving `params: unknown`
 * for Code Mode dual-schema parsing and `ErrorResponse` from
 * `formatHandlerError()`.
 */

import type {
  StandardSchemaWithJSON,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { RequestContext, ToolDefinition } from "../../types/index.js";
import type { ErrorResponse } from "../../utils/errors/categories.js";

export type { StandardSchemaWithJSON, ToolStructuredContent };

/**
 * Tool specification with compile-time `outputSchema` return-type checking.
 */
export interface TypedToolSpec<TOutput extends StandardSchemaWithJSON>
  extends Omit<ToolDefinition, "outputSchema" | "handler"> {
  outputSchema: TOutput;
  handler: (
    params: unknown,
    context: RequestContext,
  ) => Promise<ToolStructuredContent<TOutput> | ErrorResponse>;
}

/**
 * Define an adapter tool with compile-time `outputSchema` checking.
 * Returns a standard `ToolDefinition` with zero runtime wrapper overhead.
 */
export function defineTool<TOutput extends StandardSchemaWithJSON>(
  spec: TypedToolSpec<TOutput>,
): ToolDefinition {
  return spec;
}
