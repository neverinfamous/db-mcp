import {
  resolve,
  dirname,
  join,
  relative,
  isAbsolute,
  sep,
  parse as pathParse,
} from "node:path";
import { existsSync, lstatSync } from "node:fs";
import { DbMcpError } from "./errors/base.js";
import { ErrorCategory } from "./errors/categories.js";
import { ConfigurationError } from "./errors/classes.js";
import { logger } from "./logger/index.js";
import { getUnsafeWin32PathReason, resolveRealpath } from "./validate-path.js";

/**
 * Thrown when a path validation fails the security boundaries.
 */
export class IoPathError extends DbMcpError {
  constructor(message: string) {
    super(message, "SECURITY_ERROR", ErrorCategory.VALIDATION, {
      suggestion: "Check that the target path is within the allowed IO roots.",
      recoverable: false,
    });
    this.name = "IoPathError";
  }
}

const VALID_IO_EXTENSIONS = [
  ".db",
  ".sqlite",
  ".sqlite3",
  ".sql",
  ".csv",
  ".tsv",
];

function assertValidIoPathSyntax(
  targetPath: string,
  validateExtension: boolean,
): void {
  if (targetPath.includes("\x00")) {
    throw new IoPathError("Security: path must not contain null bytes.");
  }

  if (targetPath.startsWith("file:") || targetPath.includes("?")) {
    throw new IoPathError(
      "Security: SQLite URIs and query parameters are not allowed.",
    );
  }

  const unsafeWin32Reason = getUnsafeWin32PathReason(targetPath);
  if (unsafeWin32Reason !== undefined) {
    throw new IoPathError(unsafeWin32Reason);
  }

  const segments = targetPath.replace(/\\/g, "/").split("/");
  if (segments.some((s) => s === "..")) {
    throw new IoPathError("Security: Path traversal (..) detected.");
  }

  const base = segments[segments.length - 1];
  if (!base) {
    throw new IoPathError("Security: Invalid path structure.");
  }
  if (base.startsWith(".")) {
    throw new IoPathError("Security: Cannot access hidden files or dotfiles.");
  }

  if (
    validateExtension &&
    !VALID_IO_EXTENSIONS.some((ext) => base.toLowerCase().endsWith(ext))
  ) {
    throw new IoPathError(
      `Security: Invalid file extension. Allowed extensions are: ${VALID_IO_EXTENSIONS.join(", ")}`,
    );
  }
}

function resolveIterativeRealpath(resolved: string): string {
  let currentDir = resolved;
  let existingRealPath = "";

  while (currentDir !== pathParse(currentDir).root) {
    try {
      existingRealPath = resolveRealpath(currentDir);
      break;
    } catch {
      currentDir = dirname(currentDir);
    }
  }

  if (!existingRealPath) {
    try {
      existingRealPath = resolveRealpath(currentDir);
    } catch {
      existingRealPath = currentDir;
    }
  }

  const remainder = relative(currentDir, resolved);
  return remainder ? join(existingRealPath, remainder) : existingRealPath;
}

function assertWithinIoRoots(
  finalTargetPath: string,
  targetPath: string,
  allowedRoots: string[],
): void {
  if (allowedRoots.length === 0) {
    throw new IoPathError(
      "No allowed input/output roots configured for sandbox boundary. Please configure ALLOWED_IO_ROOTS env variable or pass --allowed-io-roots with absolute paths to enable filesystem operations.",
    );
  }

  const safeRoots = allowedRoots.map((root) => {
    try {
      return resolveRealpath(resolve(root));
    } catch {
      return resolve(root);
    }
  });

  const matchingRels: string[] = [];
  for (const root of safeRoots) {
    let rel = relative(root, finalTargetPath);
    if (isAbsolute(rel) && process.platform === "win32") {
      rel = relative(root.toLowerCase(), finalTargetPath.toLowerCase());
    }
    if (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)) {
      matchingRels.push(rel);
    }
  }

  if (matchingRels.length === 0) {
    throw new IoPathError(
      `Directory path escapes allowed sandbox boundaries: ${targetPath}`,
    );
  }

  const hasNonHiddenRootPath = matchingRels.some(
    (rel) => !rel.split(/[\\/]/).some((segment) => segment.startsWith(".")),
  );
  if (!hasNonHiddenRootPath) {
    throw new IoPathError(
      "Security: Cannot access hidden files or directories.",
    );
  }
}

/**
 * Validates that a target filesystem path is strictly bounded within the allowed IO roots.
 *
 * This enforces strict file-system isolation. The target path MUST reside within
 * at least one of the explicitly configured allowed roots.
 *
 * @param targetPath - The path the tool wants to read/write
 * @param allowedRoots - Array of allowed absolute root directory paths
 * @param validateExtension - Whether to restrict to known safe database extensions
 * @throws IoPathError if the path escapes the sandboxed boundaries or fails basic checks
 */
export function assertSafeIoPath(
  targetPath: string,
  allowedRoots: string[],
  validateExtension = true,
): void {
  assertValidIoPathSyntax(targetPath, validateExtension);

  const resolved = resolve(targetPath);
  const finalTargetPath = resolveIterativeRealpath(resolved);
  assertWithinIoRoots(finalTargetPath, targetPath, allowedRoots);

  let isSymlink = false;
  try {
    const stats = lstatSync(resolved);
    if (stats.isSymbolicLink()) {
      isSymlink = true;
    }
  } catch {
    // If file doesn't exist, that's fine
  }

  if (isSymlink) {
    throw new IoPathError(
      `Symlinks are strictly forbidden for file operations: ${targetPath}`,
    );
  }
}

/**
 * Parses and validates the raw ALLOWED_IO_ROOTS input from CLI or env.
 * Accepts a JSON array string or a comma-separated list of paths.
 *
 * @param raw - Raw input string
 * @returns Array of absolute paths
 * @throws Error if invalid or not absolute
 */
export function parseAllowedIoRoots(
  raw: string | undefined,
): string[] | undefined {
  if (!raw) return undefined;

  if (raw.length > 51200) {
    throw new ConfigurationError(
      "ALLOWED_IO_ROOTS configuration exceeds size limit (50KB)",
    );
  }

  let paths: string[];

  try {
    if (raw.trim().startsWith("[")) {
      const parsed: unknown = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.every((p) => typeof p === "string" && isAbsolute(p))
      ) {
        paths = parsed.filter((p): p is string => typeof p === "string");
      } else {
        throw new ConfigurationError("Must be an array of absolute paths");
      }
    } else {
      paths = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      if (paths.some((p) => !isAbsolute(p))) {
        throw new ConfigurationError("All paths must be absolute");
      }
    }
  } catch (e: unknown) {
    const errName = e instanceof Error ? e.message : String(e);
    throw new ConfigurationError(
      `Invalid ALLOWED_IO_ROOTS configuration: ${errName}`,
      "CONFIG_ERROR",
      {
        cause: e instanceof Error ? e : undefined,
      },
    );
  }

  for (const p of paths) {
    try {
      if (!existsSync(p)) {
        logger.warning(`ALLOWED_IO_ROOTS path does not exist: ${p}`);
      }
    } catch {
      // ignore
    }
  }

  return paths;
}


const MAX_SANITIZE_DEPTH = 64;

/** Linear-time redaction for markdown `[text](url)` / `![alt](url)` sequences. */
function redactMarkdownLinks(input: string): string {
  if (!input.includes("](")) return input;
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const closeMid = input.indexOf("](", cursor);
    if (closeMid === -1) {
      out += input.slice(cursor);
      break;
    }
    let openBracket = -1;
    for (let k = closeMid - 1; k >= cursor; k--) {
      if (input[k] === "[") {
        openBracket = k;
        break;
      }
      if (input[k] === "]") {
        break;
      }
    }
    if (openBracket === -1) {
      out += input.slice(cursor, closeMid + 2);
      cursor = closeMid + 2;
      continue;
    }
    const closeParen = input.indexOf(")", closeMid + 2);
    if (closeParen === -1) {
      out += input.slice(cursor);
      break;
    }
    const start = openBracket > cursor && input[openBracket - 1] === "!" ? openBracket - 1 : openBracket;
    const label = input.slice(openBracket + 1, closeMid);
    out += input.slice(cursor, start) + `(LINK REDACTED: ${label})`;
    cursor = closeParen + 1;
  }
  return out;
}

/** Linear-time redaction for markdown reference links `[text][ref]` / `![alt][ref]`. */
function redactMarkdownRefs(input: string): string {
  if (!input.includes("]")) return input;
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const closeMid = input.indexOf("]", cursor);
    if (closeMid === -1) {
      out += input.slice(cursor);
      break;
    }
    let nextBracket = closeMid + 1;
    while (nextBracket < input.length && /\s/.test(input[nextBracket] ?? "")) {
      nextBracket++;
    }
    if (input[nextBracket] !== "[") {
      out += input.slice(cursor, closeMid + 1);
      cursor = closeMid + 1;
      continue;
    }
    let open1 = -1;
    for (let k = closeMid - 1; k >= cursor; k--) {
      if (input[k] === "[") {
        open1 = k;
        break;
      }
      if (input[k] === "]") {
        break;
      }
    }
    if (open1 === -1) {
      out += input.slice(cursor, nextBracket);
      cursor = nextBracket;
      continue;
    }
    const close2 = input.indexOf("]", nextBracket + 1);
    if (close2 === -1) {
      out += input.slice(cursor);
      break;
    }
    const p1 = input.slice(open1 + 1, closeMid);
    const p2 = input.slice(nextBracket + 1, close2);
    if (/^\d+$/.test(p1) && /^\d+$/.test(p2)) {
      out += input.slice(cursor, close2 + 1);
      cursor = close2 + 1;
      continue;
    }
    const start = open1 > cursor && input[open1 - 1] === "!" ? open1 - 1 : open1;
    out += input.slice(cursor, start) + `(REF REDACTED: ${p1})`;
    cursor = close2 + 1;
  }
  return out;
}

function sanitizeStringValue(value: string): string {
  let sanitized = value.replace(
    /<\s*(system|script|instructions|tool_call|function_call|invoke|thought|ant_thinking|rule|agent_rules|user|assistant|message|role|prompt|query|context|turn|history|document|file|database_output|untrusted_remote_content|img|image|picture|iframe|object|embed|form|audio|video|source|track|link|meta|style|base|body|table|svg|math|http|https|div|span|p|a|h1|h2|h3|h4|h5|h6)([^>]*?)(?:>|$)/gi,
    "&lt;$1$2&gt;"
  );
  sanitized = sanitized.replace(
    /<\/\s*(system|script|instructions|tool_call|function_call|invoke|thought|ant_thinking|rule|agent_rules|user|assistant|message|role|prompt|query|context|turn|history|document|file|database_output|untrusted_remote_content|img|image|picture|iframe|object|embed|form|audio|video|source|track|link|meta|style|base|body|table|svg|math|http|https|div|span|p|a|h1|h2|h3|h4|h5|h6)([^>]*?)(?:>|$)/gi,
    "&lt;/$1$2&gt;"
  );
  // Neutralize markdown links and images (e.g. [text](url) or ![alt](url)) to prevent blind SSRF and exfiltration
  sanitized = sanitized.replace(/<(https?:\/\/[^>]+)>/gi, "[REDACTED_LINK]");
  sanitized = redactMarkdownLinks(sanitized);
  sanitized = redactMarkdownRefs(sanitized);
  return sanitized.replace(/^[ \t]*\[([^\]]+?)\]:[ \t]*\S+.*$/gm, "(DEF REDACTED: $1)");
}

function sanitizePromptInjectionInner(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  budget: { remaining: number },
): unknown {
  if (--budget.remaining < 0) {
    return "[TRUNCATED_BUDGET]";
  }
  if (depth > MAX_SANITIZE_DEPTH) {
    return "[Max Depth Exceeded]";
  }
  if (typeof value === "string") {
    return sanitizeStringValue(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      return value.map((item) =>
        sanitizePromptInjectionInner(item, seen, depth + 1, budget),
      );
    } finally {
      seen.delete(value);
    }
  }
  if (value !== null && typeof value === "object") {
    // Skip binary data and dates
    if (
      value instanceof Date ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(value))
    ) {
      return value;
    }

    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      const entries: [string, unknown][] = Object.entries(value);
      const result = Object.fromEntries(
        entries.map(([key, val]) => {
          const sanitizedKey = sanitizePromptInjectionInner(
            key,
            seen,
            depth + 1,
            budget,
          );
          return [
            typeof sanitizedKey === "string" ? sanitizedKey : key,
            sanitizePromptInjectionInner(val, seen, depth + 1, budget),
          ];
        }),
      );
      // Preserve the original prototype (e.g. class instances, null-proto maps)
      const proto: unknown = Object.getPrototypeOf(value);
      if (typeof proto === "object") {
        Object.setPrototypeOf(result, proto);
      }
      return result;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

/**
 * Recursively sanitizes data to prevent indirect prompt injection.
 * Replaces common XML/HTML tags like <system>, <script>, <instructions>, and LLM control tags
 * with HTML entities, and neutralizes Markdown images to prevent blind SSRF/Exfiltration.
 */
export function sanitizePromptInjection(value: unknown): unknown {
  return sanitizePromptInjectionInner(value, new WeakSet(), 0, {
    remaining: 50_000,
  });
}
