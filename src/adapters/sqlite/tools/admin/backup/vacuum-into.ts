import fsSync from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  PermissionError,
} from "../../../../../utils/errors/index.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteSingleIdentifier,
} from "../../../../../utils/index.js";
import { getUnsafeWin32PathReason } from "../../../../../utils/validate-path.js";
import { assertNoActiveTransaction } from "./attached-check.js";
import { validateCleanSchemaIdentifier } from "./restore-helpers.js";
import {
  VacuumIntoCopyCodeModeValidationSchema,
  VacuumIntoCopySchema,
  VacuumIntoCopyValidationSchema,
  VacuumIntoCopyOutputSchema,
} from "../../../schemas/admin.js";
import { rowString } from "../../../../../utils/row-accessors.js";

function normalizeComparePath(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function resolveCanonicalPathForCompare(targetPath: string): string {
  try {
    return fsSync.realpathSync(targetPath);
  } catch {
    try {
      const parentReal = fsSync.realpathSync(nodePath.dirname(targetPath));
      return nodePath.join(parentReal, nodePath.basename(targetPath));
    } catch {
      return nodePath.resolve(targetPath);
    }
  }
}

/** Compare two paths by resolved path, realpath, and inode/device equivalence across symlinks & hardlinks. */
export function isSameFileOrRealpath(pathA: string, pathB: string): boolean {
  const resolvedA = nodePath.resolve(pathA);
  const resolvedB = nodePath.resolve(pathB);
  if (normalizeComparePath(resolvedA) === normalizeComparePath(resolvedB)) {
    return true;
  }
  const canonicalA = resolveCanonicalPathForCompare(resolvedA);
  const canonicalB = resolveCanonicalPathForCompare(resolvedB);
  if (normalizeComparePath(canonicalA) === normalizeComparePath(canonicalB)) {
    return true;
  }
  const statA = fsSync.statSync(resolvedA, { throwIfNoEntry: false });
  const statB = fsSync.statSync(resolvedB, { throwIfNoEntry: false });
  return (
    statA !== undefined &&
    statB !== undefined &&
    statA.isFile() &&
    statB.isFile() &&
    statA.ino !== 0 &&
    statA.dev === statB.dev &&
    statA.ino === statB.ino
  );
}

function checkOutputPathSyntax(targetPath: string): string | undefined {
  if (targetPath.includes("\0")) {
    return "Security error: Null byte not allowed in path.";
  }
  const trimmed = targetPath.trim();
  if (trimmed.length === 0) {
    return "Security error: Output path cannot be empty.";
  }
  if (/^file:/i.test(trimmed) || targetPath.includes("?")) {
    return "Security error: SQLite URIs and query parameters are not permitted in output paths.";
  }
  const unsafeWin32 = getUnsafeWin32PathReason(targetPath);
  if (unsafeWin32 !== undefined) {
    return unsafeWin32;
  }
  if (trimmed === ".." || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(targetPath)) {
    return "Security error: Path traversal segments ('..') are not allowed.";
  }
  return undefined;
}

function isSymlinkPath(candidatePath: string): boolean {
  return (
    fsSync.lstatSync(candidatePath, { throwIfNoEntry: false })?.isSymbolicLink() ===
    true
  );
}

function permissionSecurityError(message: string): {
  error: ReturnType<typeof formatHandlerError>;
} {
  return {
    error: formatHandlerError(new PermissionError(message, "SECURITY_ERROR")),
  };
}

function resolveAllowedRootsOutputPath(
  targetPath: string,
  unresolvedTarget: string,
  allowedIoRoots: string[],
): { resolvedPath: string } | { error: ReturnType<typeof formatHandlerError> } {
  try {
    assertSafeIoPath(targetPath, allowedIoRoots);
    const resolvedOutput = nodePath.resolve(targetPath);
    let realParentCandidate = resolvedOutput;
    try {
      const parentReal = fsSync.realpathSync(nodePath.dirname(resolvedOutput));
      realParentCandidate = nodePath.join(
        parentReal,
        nodePath.basename(resolvedOutput),
      );
    } catch {
      realParentCandidate = resolvedOutput;
    }
    if (
      (resolvedOutput !== unresolvedTarget && isSymlinkPath(resolvedOutput)) ||
      (realParentCandidate !== resolvedOutput &&
        realParentCandidate !== unresolvedTarget &&
        isSymlinkPath(realParentCandidate))
    ) {
      return permissionSecurityError(
        "Security error: Symbolic links are not permitted as output paths.",
      );
    }
    return { resolvedPath: resolvedOutput };
  } catch (error: unknown) {
    return permissionSecurityError(
      error instanceof Error ? error.message : "Security error",
    );
  }
}

export function resolveSafeOutputPath(
  adapter: SqliteAdapter,
  targetPath: string,
): { resolvedPath: string } | { error: ReturnType<typeof formatHandlerError> } {
  const syntaxError = checkOutputPathSyntax(targetPath);
  if (syntaxError !== undefined) {
    return permissionSecurityError(syntaxError);
  }
  const unresolvedTarget = nodePath.resolve(targetPath);
  if (
    isSymlinkPath(targetPath) ||
    (unresolvedTarget !== targetPath && isSymlinkPath(unresolvedTarget))
  ) {
    return permissionSecurityError(
      "Security error: Symbolic links are not permitted as output paths.",
    );
  }
  const allowedIoRoots = adapter.getAllowedIoRoots();
  if (allowedIoRoots !== undefined) {
    return resolveAllowedRootsOutputPath(
      targetPath,
      unresolvedTarget,
      allowedIoRoots,
    );
  }
  const pathCheck = validateSameDirPath(
    targetPath,
    adapter.getConfiguredPath(),
  );
  if (!pathCheck.valid) {
    return permissionSecurityError(pathCheck.error);
  }
  if (
    pathCheck.resolvedPath !== targetPath &&
    pathCheck.resolvedPath !== unresolvedTarget &&
    isSymlinkPath(pathCheck.resolvedPath)
  ) {
    return permissionSecurityError(
      "Security error: Symbolic links are not permitted as output paths.",
    );
  }
  return { resolvedPath: pathCheck.resolvedPath };
}

function vacuumValidationError(
  message: string,
  outputPath: string,
  code?: string,
  suggestion?: string,
): Record<string, unknown> {
  const err = new ValidationError(
    message,
    code,
    suggestion !== undefined ? { suggestion } : undefined,
  );
  return { ...formatHandlerError(err), outputPath };
}

async function checkVacuumTargetNotAttached(
  adapter: SqliteAdapter,
  resolvedPath: string,
  outputPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const dbListResult = await adapter.executeQuery("PRAGMA database_list");
    for (const row of dbListResult.rows ?? []) {
      const attachedFile = rowString(row, "file");
      if (attachedFile && isSameFileOrRealpath(resolvedPath, attachedFile)) {
        return vacuumValidationError(
          "Cannot vacuum into a currently attached database file. Detach it first or specify a different output path.",
          outputPath,
        );
      }
    }
  } catch {
    // Ignore if PRAGMA database_list is unavailable
  }
  return undefined;
}

async function checkVacuumTargetFilesystem(
  resolvedPath: string,
  outputPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const fs = await import("node:fs/promises");
    const dir = nodePath.dirname(resolvedPath);
    try {
      const dirStats = await fs.stat(dir);
      if (!dirStats.isDirectory()) throw new Error("Parent is not a directory");
    } catch {
      return vacuumValidationError(
        "Target parent directory does not exist",
        outputPath,
        "DIRECTORY_NOT_FOUND",
        "Create the target directory before initiating VACUUM INTO.",
      );
    }

    const stats = await fs.stat(resolvedPath);
    if (stats.isDirectory()) {
      return vacuumValidationError(
        "Output path is a directory. VACUUM INTO requires a file path.",
        outputPath,
        "IS_DIRECTORY",
      );
    }
    if (!stats.isFile()) {
      return vacuumValidationError(
        "Output path must be a regular file.",
        outputPath,
        "VALIDATION_ERROR",
      );
    }
    return vacuumValidationError(
      "Output file already exists",
      outputPath,
      "FILE_ALREADY_EXISTS",
      "The specified output file already exists. Specify a different file path or remove the existing file.",
    );
  } catch (e: unknown) {
    if (e instanceof Error && "code" in e && e.code !== "ENOENT") {
      return { ...formatHandlerError(e), outputPath };
    }
    return undefined;
  }
}

async function validateVacuumTarget(
  adapter: SqliteAdapter,
  outputPath: string,
): Promise<
  | { ok: true; resolvedPath: string; escapedPath: string }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const pathOutcome = resolveSafeOutputPath(adapter, outputPath);
  if ("error" in pathOutcome) {
    return { ok: false, errorResponse: { ...pathOutcome.error, outputPath } };
  }
  const { resolvedPath } = pathOutcome;
  const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
  if (isSameFileOrRealpath(resolvedPath, configuredPath)) {
    return {
      ok: false,
      errorResponse: vacuumValidationError(
        "Cannot vacuum into the currently active database file.",
        outputPath,
      ),
    };
  }
  if (/\.(sql|csv|tsv)$/i.test(resolvedPath)) {
    return {
      ok: false,
      errorResponse: vacuumValidationError(
        "Output file must be a SQLite database file (.db, .sqlite, or .sqlite3).",
        outputPath,
        "INVALID_DATABASE_FILE",
        "Specify an output path ending in .db, .sqlite, or .sqlite3, or use sqlite_dump for SQL text exports.",
      ),
    };
  }

  const attachedErr = await checkVacuumTargetNotAttached(adapter, resolvedPath, outputPath);
  if (attachedErr !== undefined) return { ok: false, errorResponse: attachedErr };

  const fsErr = await checkVacuumTargetFilesystem(resolvedPath, outputPath);
  if (fsErr !== undefined) return { ok: false, errorResponse: fsErr };

  return { ok: true, resolvedPath, escapedPath: resolvedPath.replace(/'/g, "''") };
}

async function executeVacuumInto(
  adapter: SqliteAdapter,
  outputPath: string,
  resolvedPath: string,
  escapedPath: string,
  cleanSchema: string | undefined,
): Promise<Record<string, unknown>> {
  const start = Date.now();
  try {
    const targetSchema = cleanSchema !== undefined ? `${quoteSingleIdentifier(cleanSchema)} ` : "";
    await adapter.rawQuery(`VACUUM ${targetSchema}INTO '${escapedPath}'`);
    const duration = Date.now() - start;

    let sizeBytes: number | undefined;
    try {
      const { stat } = await import("node:fs/promises");
      sizeBytes = (await stat(resolvedPath)).size;
    } catch {
      // File size retrieval is best-effort
    }

    return {
      success: true,
      message: `Database compacted to '${outputPath}'`,
      outputPath,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      durationMs: duration,
    };
  } catch (error: unknown) {
    try {
      const fs = await import("node:fs/promises");
      await fs.unlink(resolvedPath);
    } catch {
      // Ignore if no partial file was created
    }
    const formatted = formatHandlerError(error);
    if (formatted.category === "resource" && cleanSchema !== undefined) {
      formatted.details = { ...formatted.details, resourceName: cleanSchema };
    }
    return { ...formatted, outputPath };
  }
}

async function handleVacuumInto(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode container/quote/snake_case/blank-canonical
    // heuristics behind context.isCodeMode === true so direct MCP calls
    // validate literally.
    input = isCodeMode
      ? VacuumIntoCopyCodeModeValidationSchema.parse(params)
      : VacuumIntoCopyValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  if (!adapter.isNativeBackend()) {
    return {
      ...vacuumValidationError(
        "VACUUM INTO is not available in WASM mode (no file system access).",
        input.outputPath,
      ),
      success: false,
      wasmLimitation: true,
    };
  }

  try {
    assertNoActiveTransaction(adapter, "vacuum");
  } catch (error: unknown) {
    return { ...formatHandlerError(error), outputPath: input.outputPath };
  }

  try {
    assertNoActiveTransaction(adapter, "vacuum");
  } catch (e: unknown) {
    return { ...formatHandlerError(e), outputPath: input.outputPath };
  }

  const targetResult = await validateVacuumTarget(adapter, input.outputPath);
  if (!targetResult.ok) return targetResult.errorResponse;

  let cleanSchema: string | undefined;
  if (input.schema !== undefined) {
    try {
      cleanSchema = validateCleanSchemaIdentifier(
        input.schema,
        "Specify a valid schema name (e.g., 'main' or an attached database name).",
      );
    } catch (e: unknown) {
      return { ...formatHandlerError(e), outputPath: input.outputPath };
    }
    if (cleanSchema.toLowerCase() === "temp") {
      return vacuumValidationError(
        "Cannot vacuum the temp database.",
        input.outputPath,
        "VALIDATION_ERROR",
        "Vacuum the main database or an attached database instead.",
      );
    }
  }

  return executeVacuumInto(
    adapter,
    input.outputPath,
    targetResult.resolvedPath,
    targetResult.escapedPath,
    cleanSchema,
  );
}

/**
 * VACUUM INTO — create a compacted copy of the database
 */
export function createVacuumIntoTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vacuum_into",
    description:
      "Create a compacted, defragmented copy of the database at the specified path using VACUUM INTO. Does not modify the original database. The output path must be within the explicitly authorized ALLOWED_IO_ROOTS.",
    group: "admin",
    inputSchema: VacuumIntoCopySchema,
    outputSchema: VacuumIntoCopyOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("VACUUM INTO"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleVacuumInto(adapter, params, context),
  };
}
