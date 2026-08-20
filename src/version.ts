/**
 * Version Constants
 *
 * Single source of truth — reads from package.json at runtime.
 */

import { createRequire } from "node:module";

const _require = createRequire(import.meta.url);
const pkg: unknown = _require("../package.json");

let pkgVersion = "unknown";
let pkgName = "db-mcp";

if (typeof pkg === "object" && pkg !== null) {
  if ("version" in pkg && typeof pkg.version === "string") {
    pkgVersion = pkg.version;
  }
  if ("name" in pkg && typeof pkg.name === "string") {
    pkgName = pkg.name;
  }
}

/** Server version from package.json */
export const VERSION: string = pkgVersion;

/** Package name from package.json */
export const NAME: string = pkgName;
