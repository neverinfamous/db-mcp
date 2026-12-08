/**
 * db-mcp - Code Mode Security Pattern Precompiler
 *
 * Precomputes delimiter and token triggers for blocked-pattern regexes so
 * validateCode() scans uncached scripts in a single O(N) token pass.
 */

const LEADING_BOUNDED_WORD_RE =
  /^\\b([A-Za-z_][A-Za-z0-9_]*)(?:\\b|\\s|\\\.|\\\()/;
const LEADING_UNBOUNDED_WORD_RE = /^\\b([A-Za-z_][A-Za-z0-9_]*)$/;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

export interface CompiledBlockedPattern {
  readonly pattern: RegExp;
  readonly requiresBracket: boolean;
  readonly requiresDot: boolean;
  readonly requiresParen: boolean;
  readonly requiredToken: string | undefined;
  readonly requiredLowerToken: string | undefined;
  readonly requiredSubstr: string | undefined;
}

export function compileBlockedPattern(pattern: RegExp): CompiledBlockedPattern {
  const src = pattern.source;
  const hasAlternation = src.includes("|");
  const requiresBracket =
    !hasAlternation && src.includes("\\[") && !/\\\[[?*]/.test(src);
  const requiresDot =
    !hasAlternation &&
    src.includes("\\.") &&
    !src.includes("[") &&
    !src.includes("(?<!") &&
    !/\\\.[?*]/.test(src);
  const requiresParen =
    !hasAlternation &&
    src.includes("\\(") &&
    !src.includes("[") &&
    !src.includes("(?<!") &&
    !/\\\([?*]/.test(src);

  let requiredToken: string | undefined;
  let requiredLowerToken: string | undefined;
  let requiredSubstr: string | undefined;

  if (src === "(?<!\\.\\s*)\\bimport\\s*\\(") {
    requiredToken = "import";
  } else if (!hasAlternation) {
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
      }
    }
  }

  return {
    pattern,
    requiresBracket,
    requiresDot,
    requiresParen,
    requiredToken,
    requiredLowerToken,
    requiredSubstr,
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
  const tokenSet = new Set<string>();
  for (const entry of compiledPatterns) {
    const lit =
      entry.requiredToken ?? entry.requiredLowerToken ?? entry.requiredSubstr;
    if (lit === undefined) {
      alwaysRun.push(entry);
    } else {
      tokenSet.add(lit);
    }
  }
  let combinedTokenRe: RegExp | null = null;
  if (tokenSet.size > 0) {
    const alternation = Array.from(tokenSet, (s) =>
      s.replace(REGEX_META_RE, "\\$&"),
    ).join("|");
    combinedTokenRe = new RegExp(alternation, "i");
  }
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

  const plan = getCompiledPlan(compiledPatterns);
  const candidates =
    plan.combinedTokenRe?.test(strippedCode) === true
      ? compiledPatterns
      : plan.alwaysRun;

  for (const entry of candidates) {
    if (entry.requiresBracket && !hasBracket) continue;
    if (entry.requiresDot && !hasDot) continue;
    if (entry.requiresParen && !hasParen) continue;
    if (
      entry.requiredToken !== undefined &&
      !strippedCode.includes(entry.requiredToken)
    ) {
      continue;
    }
    if (
      entry.requiredSubstr !== undefined &&
      !strippedCode.includes(entry.requiredSubstr)
    ) {
      continue;
    }
    if (entry.pattern.test(strippedCode)) {
      return entry.pattern;
    }
  }
  return undefined;
}
