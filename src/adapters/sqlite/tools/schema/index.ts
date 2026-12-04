/**
 * SQLite Schema DDL Tools
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition } from "../../../../types/index.js";

import {
  createCreateTableTool,
  createListTablesTool,
  createDescribeTableTool,
  createDropTableTool,
} from "./tables.js";
import {
  createGetIndexesTool,
  createCreateIndexTool,
  createDropIndexTool,
} from "./indexes.js";
import {
  createListTriggersTool,
  createCreateTriggerTool,
  createDropTriggerTool,
} from "./triggers.js";
import { createListConstraintsTool } from "./constraints.js";
import { createAlterTableTool } from "./alter-table.js";
import { createGenerateSeriesTool } from "./generate-series.js";
import {
  createCreateViewTool,
  createListViewsTool,
  createDropViewTool,
} from "./views.js";

export function getSchemaTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createCreateTableTool(adapter),
    createListTablesTool(adapter),
    createDescribeTableTool(adapter),
    createDropTableTool(adapter),
    createGetIndexesTool(adapter),
    createCreateIndexTool(adapter),
    createDropIndexTool(adapter),
    createListTriggersTool(adapter),
    createCreateTriggerTool(adapter),
    createDropTriggerTool(adapter),
    createListConstraintsTool(adapter),
    createAlterTableTool(adapter),
    createGenerateSeriesTool(adapter),
    createCreateViewTool(adapter),
    createListViewsTool(adapter),
    createDropViewTool(adapter),
  ];
}
