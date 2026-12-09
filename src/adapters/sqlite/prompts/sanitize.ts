/**
 * Shared prompt argument sanitizer.
 * Strips C0/C1 control characters and Unicode line/paragraph separators,
 * optionally collapses newlines for single-line fields, escapes triple/single
 * backticks, and bounds length.
 */

export interface SanitizePromptArgOptions {
  readonly singleLine?: boolean;
  readonly maxLength?: number;
  readonly escapeAllBackticks?: boolean;
}

function isDisallowedControlCode(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    code === 0x7f ||
    (code >= 0x80 && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

/**
 * Neutralize triple-or-longer backtick runs so interpolated content cannot break out of Markdown code fences.
 */
export function escapeMarkdownFences(value: string): string {
  return value.replace(/`{3,}/g, (run) => run.split("").join("\u200b"));
}

/**
 * Strip disallowed C0/C1 control characters and Unicode line/paragraph separators.
 */
export function stripPromptControlChars(value: string): string {
  const chunks: string[] = [];
  let segStart = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (isDisallowedControlCode(code)) {
      if (i > segStart) {
        chunks.push(value.slice(segStart, i));
      }
      segStart = i + 1;
    }
  }
  if (segStart === 0) {
    return value;
  }
  if (segStart < value.length) {
    chunks.push(value.slice(segStart));
  }
  return chunks.join("");
}

export function sanitizePromptArg(
  value: string,
  options?: SanitizePromptArgOptions,
): string {
  const singleLine = options?.singleLine ?? false;
  const maxLength = options?.maxLength ?? 500;
  const escapeAllBackticks = options?.escapeAllBackticks ?? false;

  let noControls = "";
  const scanLimit = singleLine
    ? value.length
    : Math.min(value.length, maxLength * 2 + 64);
  for (let i = 0; i < scanLimit; i++) {
    const code = value.charCodeAt(i);
    if (isDisallowedControlCode(code)) {
      continue;
    }
    noControls += value[i] ?? "";
    if (!singleLine && noControls.length >= maxLength + 32) {
      break;
    }
  }

  const collapsed = singleLine
    ? noControls.replace(/[\r\n]+/g, " ").trim()
    : noControls.trim();
  const escaped = escapeAllBackticks
    ? collapsed.replace(/`/g, "'")
    : escapeMarkdownFences(collapsed);

  return escaped.slice(0, maxLength).trim();
}
