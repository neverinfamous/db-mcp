/**
 * db-mcp - Code Mode API Constants Barrel
 */

import { POSITIONAL_CORE_JSON } from "./positional-core-json.js";
import { POSITIONAL_TEXT_A } from "./positional-text-a.js";
import { POSITIONAL_TEXT_B } from "./positional-text-b.js";
import { POSITIONAL_STATS } from "./positional-stats.js";
import { POSITIONAL_VECTOR_GEO } from "./positional-vector-geo.js";
import { POSITIONAL_ADMIN_OPS } from "./positional-admin-ops.js";

export {
  METHOD_ALIASES,
  GROUP_EXAMPLES,
  GROUP_PREFIX_MAP,
  KEEP_PREFIX_GROUPS,
} from "./aliases-and-examples.js";

/**
 * Maps method names to their parameter names for positional argument support.
 * Single string = first positional arg maps to this key.
 * Array = multiple positional args map to these keys in order.
 *
 * Enables:
 * - `sqlite.core.readQuery("SELECT...")` → `{ query: "SELECT..." }`
 * - `sqlite.core.describeTable("users")` → `{ table: "users" }`
 */
export const POSITIONAL_PARAM_MAP: Record<string, string | string[]> = {
  ...POSITIONAL_CORE_JSON,
  ...POSITIONAL_TEXT_A,
  ...POSITIONAL_TEXT_B,
  ...POSITIONAL_STATS,
  ...POSITIONAL_VECTOR_GEO,
  ...POSITIONAL_ADMIN_OPS,
};
