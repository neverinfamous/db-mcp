/**
 * Core Table Management Tools
 *
 * Create, list, describe, and drop tables.
 * Includes SpatiaLite system table/view/index filtering.
 */

export {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
} from "./system-filters.js";
export { extractGeneratedExpression } from "./tables-ddl-helpers.js";
export { createCreateTableTool } from "./tables-create.js";
export { createListTablesTool } from "./tables-list.js";
export { createDescribeTableTool } from "./tables-describe.js";
export { createDropTableTool } from "./tables-drop.js";
