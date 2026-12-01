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

export function buildRegexVmCode(operation: "match" | "extract"): string {
  if (operation === "match") {
    return `
      const regex = new RegExp(pattern, flags);
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(false);
          continue;
        }
        regex.lastIndex = 0;
        const isMatch = regex.test(values[i]);
        const finalMatch = invertMatch ? !isMatch : isMatch;
        results.push(finalMatch);
        if (finalMatch) {
          count++;
          if (count >= matchLimit) break;
        }
      }
    `;
  }
  return `
      const regex = new RegExp(pattern, flags);
      if (groupIndex > 0) {
        const countRegex = new RegExp("(?:|" + pattern + ")", flags);
        const countMatch = countRegex.exec("");
        const maxGroupIndex = countMatch ? countMatch.length - 1 : 0;
        if (groupIndex > maxGroupIndex) {
          throw new Error("INVALID_GROUP_INDEX:" + String(maxGroupIndex));
        }
      }
      let count = 0;
      for (let i = 0; i < values.length; i++) {
        if (values[i] === null) {
          results.push(undefined);
          continue;
        }
        regex.lastIndex = 0;
        const match = regex.exec(values[i]);
        if (match) {
          results.push(match[groupIndex] !== undefined ? match[groupIndex] : null);
          count++;
          if (count >= matchLimit) break;
        } else {
          results.push(undefined);
        }
      }
    `;
}

const REGEX_MATCH_SCRIPT = new vm.Script(buildRegexVmCode("match"), {
  filename: "regex-match-vm.js",
});
const REGEX_EXTRACT_SCRIPT = new vm.Script(buildRegexVmCode("extract"), {
  filename: "regex-extract-vm.js",
});

export function getRegexVmScript(operation: "match" | "extract"): vm.Script {
  return operation === "match" ? REGEX_MATCH_SCRIPT : REGEX_EXTRACT_SCRIPT;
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
  const effectiveFlags = resolveEffectiveRegexFlags(pattern, flags);
  const results: (boolean | string | null | undefined)[] = [];
  const context = vm.createContext({
    pattern,
    flags: effectiveFlags,
    values,
    groupIndex,
    matchLimit,
    invertMatch,
    results,
  });

  const script = getRegexVmScript(operation);
  try {
    script.runInContext(context, { timeout: timeoutMs });
    return results;
  } catch (err: unknown) {
    translateRegexVmError(err, pattern, groupIndex, timeoutMs);
  }
}
