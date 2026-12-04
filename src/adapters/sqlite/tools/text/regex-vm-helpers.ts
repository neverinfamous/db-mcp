/**
 * VM Regex Execution Helpers
 *
 * Isolates regex compilation, flag resolution, VM script generation,
 * and V8 error translation for `executeRegexSafely`.
 */

import vm from "node:vm";
import { TimeoutError, ValidationError } from "../../../../utils/errors/index.js";

export function resolveEffectiveRegexFlags(
  pattern: string,
  flags: string,
): string {
  if (!/^[gimsuy]*$/.test(flags)) {
    throw new ValidationError(
      `Invalid regex pattern or flags: Invalid flags supplied to RegExp constructor '${flags}'`,
      "INVALID_REGEX_PATTERN",
      { suggestion: "Check your regex pattern and flags for syntax errors." },
    );
  }
  let effectiveFlags = flags;
  if (effectiveFlags.includes("u") || effectiveFlags.includes("v")) {
    return effectiveFlags;
  }
  const hasUnicodeEscape =
    /(?<!\\)(?:\\\\)*\\(?:[pP]\{[^}]+\}|u\{[0-9a-fA-F]+\})/.test(pattern);
  if (hasUnicodeEscape) {
    try {
      new RegExp(pattern, effectiveFlags + "u");
      effectiveFlags += "u";
    } catch {
      // Leave effectiveFlags unchanged if valid without "u" or let VM report error
    }
    return effectiveFlags;
  }
  try {
    new RegExp(pattern, effectiveFlags);
  } catch {
    try {
      new RegExp(pattern, effectiveFlags + "u");
      effectiveFlags += "u";
    } catch {
      // Leave effectiveFlags unchanged so VM reports the original error
    }
  }
  return effectiveFlags;
}

export function buildRegexCompileCode(operation: "match" | "extract"): string {
  const groupCheck =
    operation === "extract"
      ? `
      if (groupIndex > 0) {
        const countRegex = new RegExp("(?:|" + pattern + ")", flags);
        const countMatch = countRegex.exec("");
        const maxGroupIndex = countMatch ? countMatch.length - 1 : 0;
        if (groupIndex > maxGroupIndex) {
          throw new Error("INVALID_GROUP_INDEX:" + String(maxGroupIndex));
        }
      }`
      : "";
  return `
    const __compiledRegex = new RegExp(pattern, flags);${groupCheck}
  `;
}

export function buildRegexEvalCode(operation: "match" | "extract"): string {
  if (operation === "match") {
    return `
      const results = [];
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(false);
          continue;
        }
        __compiledRegex.lastIndex = 0;
        const isMatch = __compiledRegex.test(values[i]);
        const finalMatch = invertMatch ? !isMatch : isMatch;
        results.push(finalMatch);
        if (finalMatch) {
          count++;
          if (count >= matchLimit) break;
        }
      }
      results;
    `;
  }
  return `
      const results = [];
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(undefined);
          continue;
        }
        __compiledRegex.lastIndex = 0;
        const match = __compiledRegex.exec(values[i]);
        if (match) {
          results.push(match[groupIndex] !== undefined ? match[groupIndex] : null);
          count++;
          if (count >= matchLimit) break;
        } else {
          results.push(undefined);
        }
      }
      results;
    `;
}

const REGEX_COMPILE_SCRIPTS = {
  match: new vm.Script(buildRegexCompileCode("match"), {
    filename: "regex-compile-match-vm.js",
  }),
  extract: new vm.Script(buildRegexCompileCode("extract"), {
    filename: "regex-compile-extract-vm.js",
  }),
} as const;

const REGEX_EVAL_SCRIPTS = {
  match: new vm.Script(buildRegexEvalCode("match"), {
    filename: "regex-eval-match-vm.js",
  }),
  extract: new vm.Script(buildRegexEvalCode("extract"), {
    filename: "regex-eval-extract-vm.js",
  }),
} as const;

export interface RegexVmSession {
  evaluateChunk(
    values: (string | null)[],
    matchLimit?: number,
    invertMatch?: boolean,
    timeoutMs?: number,
  ): (boolean | string | null | undefined)[];
}

export function translateRegexVmError(
  err: unknown,
  pattern: string,
  groupIndex: number,
  timeoutMs = 1000,
): never {
  const errorMsg =
    err instanceof Error
      ? err.message
      : typeof err === "object" &&
          err !== null &&
          "message" in err &&
          typeof err.message === "string"
        ? err.message
        : String(err);

  if (/timed out/i.test(errorMsg)) {
    throw new TimeoutError(
      "Regex execution timed out. Pattern may be too complex (possible ReDoS).",
      "REGEX_TIMEOUT",
      { timeoutMs },
    );
  }
  if (errorMsg.startsWith("INVALID_GROUP_INDEX:")) {
    const maxGroupStr = errorMsg.slice("INVALID_GROUP_INDEX:".length);
    throw new ValidationError(
      `Capture group index ${String(groupIndex)} exceeds the number of capture groups in pattern (max group index: ${maxGroupStr}).`,
      "INVALID_GROUP_INDEX",
      {
        suggestion: `Use groupIndex between 0 and ${maxGroupStr}.`,
      },
    );
  }
  if (
    /Invalid regular expression/i.test(errorMsg) ||
    /Invalid flags/i.test(errorMsg)
  ) {
    // Strip V8's `/pattern/flags:` segment so DbMcpError path sanitization does not mistake it for a file path
    const cleanErrorMsg = errorMsg.replace(
      /Invalid regular expression:\s*\/.*\/[a-z]*:\s*/is,
      "Invalid regular expression: ",
    );
    const hasInlineFlag = /\(\?[imsux-]+[:)]/.test(pattern);
    throw new ValidationError(
      `Invalid regex pattern or flags: ${cleanErrorMsg}`,
      "INVALID_REGEX_PATTERN",
      {
        suggestion: hasInlineFlag
          ? "JavaScript RegExp does not support inline modifiers like (?i). Remove them and pass flags (e.g., flags: 'i') instead."
          : "Check your regex pattern and flags for syntax errors.",
      },
    );
  }
  throw err instanceof Error ? err : new Error(errorMsg);
}

function normalizeVmRegexResults(
  raw: unknown,
): (boolean | string | null | undefined)[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const items: unknown[] = raw;
  const out: (boolean | string | null | undefined)[] = [];
  for (const item of items) {
    if (
      typeof item === "boolean" ||
      typeof item === "string" ||
      item === null ||
      item === undefined
    ) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Compile a regex once inside an isolated V8 VM context for reuse across table scan chunks.
 */
export function createRegexVmSession(
  pattern: string,
  operation: "match" | "extract",
  groupIndex = 0,
  flags = "",
  compileTimeoutMs = 1000,
): RegexVmSession {
  const effectiveFlags = resolveEffectiveRegexFlags(pattern, flags);
  const context = vm.createContext({
    pattern,
    flags: effectiveFlags,
    groupIndex,
    values: [] as (string | null)[],
    matchLimit: 100,
    invertMatch: false,
  });

  try {
    REGEX_COMPILE_SCRIPTS[operation].runInContext(context, {
      timeout: compileTimeoutMs,
    });
  } catch (err: unknown) {
    translateRegexVmError(err, pattern, groupIndex, compileTimeoutMs);
  }

  const evalScript = REGEX_EVAL_SCRIPTS[operation];
  return {
    evaluateChunk(
      values: (string | null)[],
      matchLimit = 100,
      invertMatch = false,
      timeoutMs = 1000,
    ): (boolean | string | null | undefined)[] {
      context["values"] = values;
      context["matchLimit"] = matchLimit;
      context["invertMatch"] = invertMatch;
      try {
        const res: unknown = evalScript.runInContext(context, {
          timeout: timeoutMs,
        });
        return normalizeVmRegexResults(res);
      } catch (err: unknown) {
        translateRegexVmError(err, pattern, groupIndex, timeoutMs);
      } finally {
        context["values"] = [];
      }
    },
  };
}

/**
 * Compile and evaluate a regular expression inside a bounded V8 VM context.
 */
export function executeRegexSafely(
  pattern: string,
  values: (string | null)[],
  operation: "match" | "extract",
  groupIndex = 0,
  matchLimit = 100,
  flags = "",
  invertMatch = false,
  timeoutMs = 1000,
): (boolean | string | null | undefined)[] {
  const session = createRegexVmSession(
    pattern,
    operation,
    groupIndex,
    flags,
    timeoutMs,
  );
  return session.evaluateChunk(values, matchLimit, invertMatch, timeoutMs);
}
