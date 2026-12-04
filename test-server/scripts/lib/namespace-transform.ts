import {
  GROUP_PREFIX_MAP,
  KEEP_PREFIX_GROUPS,
} from "../../../src/codemode/api-constants.js";
import { toolNameToMethodName } from "../../../src/codemode/api.js";

export { GROUP_PREFIX_MAP, KEEP_PREFIX_GROUPS };

export function toCodeModeName(toolName: string, groupName: string): string {
  return `sqlite.${groupName}.${toolNameToMethodName(toolName, groupName)}`;
}
