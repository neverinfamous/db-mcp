/**
 * Text Matching & Validation Algorithms
 *
 * Levenshtein distance, Metaphone, Soundex, accent stripping, and validation regex patterns.
 */

const MAX_LEVENSHTEIN_LENGTH = 256;
const scratchPrevRow = new Int32Array(MAX_LEVENSHTEIN_LENGTH + 1);
const scratchCurrRow = new Int32Array(MAX_LEVENSHTEIN_LENGTH + 1);

const SOUNDEX_MAPPING = new Map<string, string>([
  ["B", "1"],
  ["F", "1"],
  ["P", "1"],
  ["V", "1"],
  ["C", "2"],
  ["G", "2"],
  ["J", "2"],
  ["K", "2"],
  ["Q", "2"],
  ["S", "2"],
  ["X", "2"],
  ["Z", "2"],
  ["D", "3"],
  ["T", "3"],
  ["L", "4"],
  ["M", "5"],
  ["N", "5"],
  ["R", "6"],
]);

/**
 * Calculate Levenshtein distance between two strings
 */
export function levenshtein(
  a: string,
  b: string,
  maxDistance?: number,
): number {
  let aLower = a.toLowerCase();
  let bLower = b.toLowerCase();

  // Handle edge cases
  if (aLower === bLower) return 0;
  if (aLower.length === 0) return bLower.length;
  if (bLower.length === 0) return aLower.length;

  // Early exit if length difference exceeds maxDistance
  if (
    maxDistance !== undefined &&
    Math.abs(aLower.length - bLower.length) > maxDistance
  ) {
    return Math.abs(aLower.length - bLower.length);
  }

  // Guard against massive strings to prevent OOM / CPU exhaustion
  // Cap at 255 characters (similar to phonetic matching) for reasonable performance
  const origLenA = aLower.length;
  const origLenB = bLower.length;
  let tailPenalty = 0;
  if (origLenA > 255 || origLenB > 255) {
    const maxChunkedLen = 4096;
    const chunkBound = Math.min(Math.max(origLenA, origLenB), maxChunkedLen);
    for (let offset = 255; offset < chunkBound; offset += 255) {
      const chunkA = aLower.slice(offset, offset + 255);
      const chunkB = bLower.slice(offset, offset + 255);
      if (chunkA.length > 0 && chunkB.length > 0) {
        tailPenalty += levenshtein(chunkA, chunkB);
      } else {
        tailPenalty += Math.abs(chunkA.length - chunkB.length);
      }
    }
    if (origLenA > maxChunkedLen || origLenB > maxChunkedLen) {
      const remA = aLower.slice(maxChunkedLen);
      const remB = bLower.slice(maxChunkedLen);
      tailPenalty +=
        remA === remB
          ? 0
          : Math.max(1, Math.abs(remA.length - remB.length));
    }
  }

  if (aLower.length > 255) aLower = aLower.substring(0, 255);
  if (bLower.length > 255) bLower = bLower.substring(0, 255);

  let prevRow = scratchPrevRow;
  let currRow = scratchCurrRow;

  for (let j = 0; j <= aLower.length; j++) {
    prevRow[j] = j;
  }

  for (let i = 1; i <= bLower.length; i++) {
    currRow[0] = i;
    for (let j = 1; j <= aLower.length; j++) {
      const cost = (bLower[i - 1] === aLower[j - 1]) ? 0 : 1;
      const del = (prevRow[j] ?? 0) + 1;
      const ins = (currRow[j - 1] ?? 0) + 1;
      const sub = (prevRow[j - 1] ?? 0) + cost;
      currRow[j] = Math.min(del, ins, sub);
    }
    const temp = prevRow;
    prevRow = currRow;
    currRow = temp;
  }

  return (prevRow[aLower.length] ?? 0) + tailPenalty;
}

/**
 * Simple Metaphone implementation
 */
export function metaphone(word: string): string {
  const vowels = "AEIOU";
  let result = "";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  let w = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!w) return "";

  if (/^(KN|GN|PN|AE|WR)/.test(w)) {
    w = w.slice(1);
  } else if (w.startsWith("WH")) {
    w = "W" + w.slice(2);
  } else if (w.startsWith("X")) {
    w = "S" + w.slice(1);
  }

  for (let i = 0; i < w.length && result.length < 4; i++) {
    const c = w.charAt(i);
    const prev = i > 0 ? w.charAt(i - 1) : "";
    const next = i < w.length - 1 ? w.charAt(i + 1) : "";

    // Skip duplicate adjacent letters
    if (c === prev && c !== "C") continue;

    // Skip vowels except at start
    if (vowels.includes(c) && i > 0) continue;

    // Consonant rules
    if (c === "B" && i === w.length - 1 && prev === "M") continue;
    if (c === "C") {
      if (next === "H") {
        result += "X";
        i++;
      } else if (next !== "" && "IEY".includes(next)) result += "S";
      else result += "K";
    } else if (c === "D") {
      const afterNext = w.charAt(i + 2);
      if (next === "G" && afterNext !== "" && "IEY".includes(afterNext)) {
        result += "J";
        i++;
      } else result += "T";
    } else if (c === "G") {
      if (next === "H") continue;
      if (next !== "" && "IEY".includes(next)) result += "J";
      else result += "K";
    } else if (c === "K" && prev === "C") continue;
    else if (c === "P" && next === "H") {
      result += "F";
      i++;
    } else if (c === "Q") result += "K";
    else if (c === "S" && next === "H") {
      result += "X";
      i++;
    } else if (c === "T" && next === "H") {
      result += "0";
      i++;
    } else if (c === "V") result += "F";
    else if (c === "W" && next !== "" && vowels.includes(next)) result += "W";
    else if (c === "Y" && next !== "" && vowels.includes(next)) result += "Y";
    else if (c === "X") result += "KS";
    else if (c === "Z") result += "S";
    else if (!"HWY".includes(c)) result += c;
  }

  return result;
}

/**
 * Strip accents from text
 */
export function stripAccents(text: string): string {
  const nfd = text.normalize("NFD");
  const stripped = nfd.replace(/[\u0300-\u036f]/g, "");
  return stripped === nfd ? text : stripped.normalize("NFC");
}

/**
 * Simple Soundex implementation for phonetic matching
 */
export function soundex(word: string): string {
  if (!word) return "0000";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  const upper = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!upper) return "0000";

  let result = upper[0] ?? "0";
  for (let i = 1; i < upper.length && result.length < 4; i++) {
    const char = upper[i];
    if (char !== undefined) {
      const code = SOUNDEX_MAPPING.get(char);
      if (code !== undefined && !result.endsWith(code)) {
        result += code;
      }
    }
  }
  return (result + "000").slice(0, 4);
}

/**
 * Validation patterns
 */
export const VALIDATION_PATTERNS: Record<string, RegExp> = {
  email: /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,
  phone: /^[+]?(?:[0-9]{1,4}[-\s.]?)?[(]?[0-9]{1,4}[)]?[-\s./0-9]{6,}$/,
  url: /^https?:\/\/[^\s/$.?#][^\s]+$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  ipv4: /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/,
};
