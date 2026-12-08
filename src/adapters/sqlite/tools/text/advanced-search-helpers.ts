/**
 * Advanced Search Scoring & Evaluation Helpers
 *
 * Cell decoding, Levenshtein similarity scoring, Soundex phonetic matching,
 * and facet summarization for `sqlite_advanced_search`.
 */

import { extractRowId, truncateSurrogateSafe } from "./helpers.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
import { levenshtein, soundex } from "./formatting.js";

export interface AdvancedSearchMatch {
  rowid: number | string;
  text: string;
  matchTypes: string[];
  bestScore: number;
  bestType: string;
}

export function formatSearchTermSummary(term: string): string {
  return term.length > 100 ? truncateSurrogateSafe(term, 100, "...") : term;
}

export function buildEmptySearchResult(
  searchTerm: string,
  techniques: string[],
  includeFacets: boolean,
): Record<string, unknown> {
  return {
    success: true,
    searchTerm: formatSearchTermSummary(searchTerm),
    techniques,
    matchCount: 0,
    matches: [],
    ...(includeFacets
      ? { facets: Object.fromEntries(techniques.map((t) => [t, 0])) }
      : {}),
  };
}

const UTF8_DECODER = new TextDecoder();

function decodeAdvancedCellText(rawValue: unknown): string {
  let text = "";
  if (typeof rawValue === "string") {
    text = rawValue;
  } else if (
    typeof rawValue === "number" ||
    typeof rawValue === "boolean" ||
    typeof rawValue === "bigint"
  ) {
    text = String(rawValue);
  } else if (rawValue instanceof Uint8Array) {
    try {
      text = UTF8_DECODER.decode(rawValue.subarray(0, 32768));
    } catch {
      text = "";
    }
  } else if (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) {
    try {
      text = rawValue.subarray(0, 32768).toString("utf8");
    } catch {
      text = "";
    }
  } else if (rawValue !== null && rawValue !== undefined && typeof rawValue === "object") {
    try {
      text = stringifyWithBigInt(rawValue, 2);
    } catch {
      text = "";
    }
  }
  return text.length > 32768 ? truncateSurrogateSafe(text, 32768) : text;
}

function computeFuzzySimilarity(
  a: string,
  b: string,
  threshold: number,
): number {
  const maxFullLen = Math.max(a.length, b.length);
  if (maxFullLen === 0) return 1;
  const lenDiff = Math.abs(a.length - b.length);
  const lengthBoundSim = 1 - lenDiff / maxFullLen;
  if (lengthBoundSim < threshold) return 0;
  const maxDist = Math.ceil(maxFullLen * (1 - threshold));
  const distance = levenshtein(a, b, maxDist);
  if (distance > maxDist) return 0;
  return Math.max(0, Math.min(lengthBoundSim, 1 - distance / maxFullLen));
}

function bestPhraseSimilarity(
  needle: string,
  haystackTokens: string[],
  phraseLen: number,
  threshold: number,
  initialBest: number,
): number {
  let bestSim = initialBest;
  if (phraseLen <= 0 || haystackTokens.length < phraseLen) {
    return bestSim;
  }
  for (let i = 0; i <= haystackTokens.length - phraseLen; i++) {
    const phrase = haystackTokens.slice(i, i + phraseLen).join(" ");
    const similarity = computeFuzzySimilarity(needle, phrase, threshold);
    if (similarity > bestSim) bestSim = similarity;
    if (bestSim === 1) break;
  }
  return bestSim;
}

function computeBestFuzzyScore(
  text: string,
  trimmedSearch: string,
  searchTerms: string[],
  cleanSearchTokens: string[],
  cleanTokensForRow: string[],
  threshold: number,
): number {
  let bestSim = 0;
  const words = text.split(/\s+/).filter(Boolean).slice(0, 200);
  const cleanTokens =
    cleanTokensForRow.length > 200
      ? cleanTokensForRow.slice(0, 200)
      : cleanTokensForRow;
  const n = searchTerms.length;

  if (n === 1) {
    const singleTerm = searchTerms[0] ?? trimmedSearch;
    bestSim = bestPhraseSimilarity(singleTerm, words, 1, threshold, bestSim);
    if (bestSim < 1) {
      const cn = cleanSearchTokens.length;
      if (cn === 1) {
        bestSim = bestPhraseSimilarity(
          cleanSearchTokens[0] ?? singleTerm,
          cleanTokens,
          1,
          threshold,
          bestSim,
        );
      } else if (cn > 1) {
        bestSim = bestPhraseSimilarity(
          cleanSearchTokens.join(" "),
          cleanTokens,
          cn,
          threshold,
          bestSim,
        );
      }
    }
  } else if (n > 1) {
    bestSim = bestPhraseSimilarity(trimmedSearch, words, n, threshold, bestSim);
    const cn = cleanSearchTokens.length;
    if (bestSim < 1 && cn > 0) {
      bestSim = bestPhraseSimilarity(
        cleanSearchTokens.join(" "),
        cleanTokens,
        cn,
        threshold,
        bestSim,
      );
    }
  }

  const fullSim = computeFuzzySimilarity(trimmedSearch, text, threshold);
  return fullSim > bestSim ? fullSim : bestSim;
}

function matchesPhoneticTokens(
  cleanTokens: string[],
  searchSoundexSet: ReadonlySet<string>,
): boolean {
  for (const word of cleanTokens) {
    if (searchSoundexSet.has(soundex(word))) {
      return true;
    }
  }
  return false;
}

export function evaluateAdvancedSearchRows(
  rows: Record<string, unknown>[],
  techniques: string[],
  rawSearchTerm: string,
  trimmedSearch: string,
  fuzzyThreshold: number,
): AdvancedSearchMatch[] {
  const wantExact = techniques.includes("exact");
  const wantFuzzy = techniques.includes("fuzzy");
  const wantPhonetic = techniques.includes("phonetic");

  const rawSearchLower = rawSearchTerm.toLowerCase();
  const trimmedSearchLower = trimmedSearch.toLowerCase();
  const searchTerms = trimmedSearch.split(/\s+/).filter(Boolean).slice(0, 50);
  const cleanSearchTokens = trimmedSearch
    .split(/[\s\p{P}]+/u)
    .filter(Boolean)
    .slice(0, 50);
  const searchSoundexSet = new Set<string>();
  for (const w of cleanSearchTokens) {
    const sx = soundex(w);
    if (sx !== "0000") searchSoundexSet.add(sx);
  }
  const maxCleanTokenCount = wantPhonetic ? 500 : 200;

  const allMatches: AdvancedSearchMatch[] = [];
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    if (!row) continue;
    const text = decodeAdvancedCellText(row["value"]);
    const textLower = wantExact ? text.toLowerCase() : "";
    const matches: { type: string; score: number }[] = [];

    if (
      wantExact &&
      (textLower.includes(rawSearchLower) ||
        (trimmedSearchLower.length > 0 &&
          textLower.includes(trimmedSearchLower)))
    ) {
      matches.push({ type: "exact", score: 1.0 });
    }

    const cleanTokensForRow =
      wantFuzzy || (wantPhonetic && searchSoundexSet.size > 0)
        ? text.split(/[\s\p{P}]+/u).filter(Boolean).slice(0, maxCleanTokenCount)
        : [];

    if (wantFuzzy) {
      const bestSim = computeBestFuzzyScore(
        text,
        trimmedSearch,
        searchTerms,
        cleanSearchTokens,
        cleanTokensForRow,
        fuzzyThreshold,
      );
      if (bestSim >= fuzzyThreshold) {
        matches.push({ type: "fuzzy", score: bestSim });
      }
    }

    if (
      wantPhonetic &&
      searchSoundexSet.size > 0 &&
      matchesPhoneticTokens(cleanTokensForRow, searchSoundexSet)
    ) {
      matches.push({ type: "phonetic", score: 0.8 });
    }

    if (matches.length === 0) continue;
    const best = matches.reduce((a, b) => (a.score >= b.score ? a : b));
    allMatches.push({
      rowid: extractRowId(row, rowIdx + 1),
      text: text.length > 100 ? truncateSurrogateSafe(text, 100, "...") : text,
      matchTypes: matches.map((m) => m.type),
      bestScore: Math.round(best.score * 1000) / 1000,
      bestType: best.type,
    });
  }
  return allMatches;
}
