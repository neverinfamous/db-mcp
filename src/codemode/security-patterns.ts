/**
 * db-mcp - Code Mode Security Pattern Precompiler
 *
 * Precomputes delimiter and token triggers for blocked-pattern regexes so
 * validateCode() scans uncached scripts in a single O(N) token pass.
 */

const LEADING_BOUNDED_WORD_RE =
  /^\\b([A-Za-z_][A-Za-z0-9_]*)(?:\\b|(?:\\s\*)?(?:\\s(?!\?|\*)|\\\.(?!\?|\*)|\\\((?!\?|\*)))/;
const LEADING_UNBOUNDED_WORD_RE = /^\\b([A-Za-z_][A-Za-z0-9_]*)$/;
const OBJECT_PROP_PATTERN_RE =
  /^\\bObject\\s\*\\\.\\s\*([A-Za-z_][A-Za-z0-9_]*)$/;
const NEW_CTOR_PATTERN_RE =
  /^\\bnew\\s\+([A-Za-z_][A-Za-z0-9_]*)\\s\*\\\($/;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

export interface CompiledBlockedPattern {
  readonly pattern: RegExp;
  readonly requiresBracket: boolean;
  readonly requiresDot: boolean;
  readonly requiresParen: boolean;
  readonly requiresPlus: boolean;
  readonly requiresBacktick: boolean;
  readonly requiredToken: string | undefined;
  readonly requiredLowerToken: string | undefined;
  readonly requiredSubstr: string | undefined;
  readonly requiredLowerAnyOf: readonly string[] | undefined;
}

interface PatternDelimiterInfo {
  readonly hasTopLevelAlternation: boolean;
  readonly hasTopLevelBracket: boolean;
  readonly hasTopLevelDot: boolean;
  readonly hasTopLevelParen: boolean;
  readonly hasTopLevelPlus: boolean;
  readonly hasTopLevelBacktick: boolean;
  readonly hasLookbehind: boolean;
}

function analyzePatternDelimiters(src: string): PatternDelimiterInfo {
  let depth = 0;
  let inClass = false;
  let hasTopLevelAlternation = false;
  let hasTopLevelBracket = false;
  let hasTopLevelDot = false;
  let hasTopLevelParen = false;
  let hasTopLevelPlus = false;
  let hasTopLevelBacktick = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      const next = src[i + 1];
      const afterNext = src[i + 2];
      if (!inClass && depth === 0 && afterNext !== "?" && afterNext !== "*") {
        if (next === "[") hasTopLevelBracket = true;
        else if (next === ".") hasTopLevelDot = true;
        else if (next === "(") hasTopLevelParen = true;
        else if (next === "+") hasTopLevelPlus = true;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "`" && depth === 0) {
      hasTopLevelBacktick = true;
    } else if (ch === "[") {
      inClass = true;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (ch === "|" && depth === 0) {
      hasTopLevelAlternation = true;
    }
  }
  return {
    hasTopLevelAlternation,
    hasTopLevelBracket,
    hasTopLevelDot,
    hasTopLevelParen,
    hasTopLevelPlus,
    hasTopLevelBacktick,
    hasLookbehind: src.includes("(?<!"),
  };
}

export function compileBlockedPattern(pattern: RegExp): CompiledBlockedPattern {
  const src = pattern.source;
  const d = analyzePatternDelimiters(src);
  const requiresBracket = !d.hasTopLevelAlternation && d.hasTopLevelBracket;
  const requiresDot =
    !d.hasTopLevelAlternation && d.hasTopLevelDot && !d.hasLookbehind;
  const requiresParen =
    !d.hasTopLevelAlternation && d.hasTopLevelParen && !d.hasLookbehind;
  const requiresPlus =
    !d.hasTopLevelAlternation && d.hasTopLevelPlus && !d.hasLookbehind;
  const requiresBacktick =
    !d.hasTopLevelAlternation && d.hasTopLevelBacktick && !d.hasLookbehind;

  let requiredToken: string | undefined;
  let requiredLowerToken: string | undefined;
  let requiredSubstr: string | undefined;
  let requiredLowerAnyOf: readonly string[] | undefined;

  if (src === "(?<!\\.\\s*)\\bimport\\s*\\(") {
    requiredToken = "import";
  } else if (!d.hasTopLevelAlternation) {
    const objPropMatch = !pattern.ignoreCase
      ? OBJECT_PROP_PATTERN_RE.exec(src)
      : null;
    const newCtorMatch = NEW_CTOR_PATTERN_RE.exec(src);
    if (objPropMatch?.[1] !== undefined) {
      requiredSubstr = objPropMatch[1];
    } else if (newCtorMatch?.[1] !== undefined) {
      if (pattern.ignoreCase) {
        requiredLowerToken = newCtorMatch[1].toLowerCase();
      } else {
        requiredToken = newCtorMatch[1];
      }
    } else {
      const bounded = LEADING_BOUNDED_WORD_RE.exec(src);
      if (bounded?.[1] !== undefined) {
        if (pattern.ignoreCase) {
          requiredLowerToken = bounded[1].toLowerCase();
        } else {
          requiredToken = bounded[1];
        }
      } else if (!pattern.ignoreCase) {
        const unbounded = LEADING_UNBOUNDED_WORD_RE.exec(src);
        if (unbounded?.[1] !== undefined) {
          requiredSubstr = unbounded[1];
        } else if (src.includes("constructor")) {
          requiredSubstr = "constructor";
        }
      } else if (src.includes("constructor") && src.includes("proto")) {
        requiredLowerAnyOf = ["constructor", "proto"];
      } else if (src.includes("constructor") && !src.includes("|")) {
        requiredLowerAnyOf = ["constructor"];
      }
    }
  }

  return {
    pattern,
    requiresBracket,
    requiresDot,
    requiresParen,
    requiresPlus,
    requiresBacktick,
    requiredToken,
    requiredLowerToken,
    requiredSubstr,
    requiredLowerAnyOf,
  };
}

interface CompiledPatternPlan {
  readonly alwaysRun: readonly CompiledBlockedPattern[];
  readonly combinedTokenRe: RegExp | null;
}

const planCache = new WeakMap<
  readonly CompiledBlockedPattern[],
  CompiledPatternPlan
>();

function getCompiledPlan(
  compiledPatterns: readonly CompiledBlockedPattern[],
): CompiledPatternPlan {
  const cached = planCache.get(compiledPatterns);
  if (cached !== undefined) return cached;

  const alwaysRun: CompiledBlockedPattern[] = [];
  const wordTokens = new Set<string>();
  const substrTokens = new Set<string>();
  for (const entry of compiledPatterns) {
    if (entry.requiredToken !== undefined) {
      wordTokens.add(entry.requiredToken);
    } else if (entry.requiredLowerToken !== undefined) {
      wordTokens.add(entry.requiredLowerToken);
    } else if (entry.requiredSubstr !== undefined) {
      substrTokens.add(entry.requiredSubstr);
    } else if (entry.requiredLowerAnyOf !== undefined) {
      for (const s of entry.requiredLowerAnyOf) substrTokens.add(s);
    } else {
      alwaysRun.push(entry);
    }
  }
  const parts: string[] = [];
  if (wordTokens.size > 0) {
    const wordAlt = Array.from(wordTokens, (s) =>
      s.replace(REGEX_META_RE, "\\$&"),
    ).join("|");
    parts.push(`\\b(?:${wordAlt})\\b`);
  }
  if (substrTokens.size > 0) {
    const substrAlt = Array.from(substrTokens, (s) =>
      s.replace(REGEX_META_RE, "\\$&"),
    ).join("|");
    parts.push(substrAlt);
  }
  const combinedTokenRe =
    parts.length > 0 ? new RegExp(parts.join("|"), "i") : null;
  const plan: CompiledPatternPlan = { alwaysRun, combinedTokenRe };
  planCache.set(compiledPatterns, plan);
  return plan;
}

export function findFirstBlockedPattern(
  strippedCode: string,
  compiledPatterns: readonly CompiledBlockedPattern[],
): RegExp | undefined {
  const hasBracket = strippedCode.includes("[");
  const hasDot = strippedCode.includes(".");
  const hasParen = strippedCode.includes("(");
  const hasPlus = strippedCode.includes("+");
  const hasBacktick = strippedCode.includes("`");

  const plan = getCompiledPlan(compiledPatterns);
  const candidates =
    plan.combinedTokenRe?.test(strippedCode) === true
      ? compiledPatterns
      : plan.alwaysRun;

  let lowerCode: string | undefined;
  for (const entry of candidates) {
    if (entry.requiresBracket && !hasBracket) continue;
    if (entry.requiresDot && !hasDot) continue;
    if (entry.requiresParen && !hasParen) continue;
    if (entry.requiresPlus && !hasPlus) continue;
    if (entry.requiresBacktick && !hasBacktick) continue;
    if (
      entry.requiredToken !== undefined &&
      !strippedCode.includes(entry.requiredToken)
    ) {
      continue;
    }
    if (entry.requiredLowerToken !== undefined) {
      lowerCode ??= strippedCode.toLowerCase();
      if (!lowerCode.includes(entry.requiredLowerToken)) {
        continue;
      }
    }
    if (
      entry.requiredSubstr !== undefined &&
      !strippedCode.includes(entry.requiredSubstr)
    ) {
      continue;
    }
    if (entry.requiredLowerAnyOf !== undefined) {
      const lc = (lowerCode ??= strippedCode.toLowerCase());
      if (!entry.requiredLowerAnyOf.some((s) => lc.includes(s))) {
        continue;
      }
    }
    if (entry.pattern.test(strippedCode)) {
      return entry.pattern;
    }
  }
  return undefined;
}
