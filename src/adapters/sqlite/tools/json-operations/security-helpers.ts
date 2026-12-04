/**
 * JSON Security Scan Helpers
 *
 * Detection patterns, recursive node scanning, and chunked async batch scanner
 * for sqlite_json_security_scan.
 */

import { isRecord } from "../../../../utils/type-guards.js";

export interface SecurityIssueRecord {
  type: string;
  key: string;
  count: number;
}

const SENSITIVE_KEYS = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "apikey",
  "auth",
  "credential",
  "ssn",
  "credit_card",
  "cvv",
]);

const SQL_INJECTION_PATTERN =
  /\bSELECT\s+[\s\S]{1,500}?\bFROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+[\s\S]{1,500}?\bSET\b|\bDELETE\s+FROM\b|\bDROP\s+(?:TABLE|DATABASE|INDEX|VIEW|TRIGGER)\b|\bUNION\s+(?:ALL\s+)?SELECT\b|--\s*$|;\s*(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|PRAGMA)\b|'\s*OR\s+(?:\d+\s*=\s*\d+|'[^']*'\s*=\s*(?:'[^']*'|'[^']+))/i;

const XSS_PATTERN =
  /<script|javascript:|on(?:click|load|error|mouseover)\s*=|<iframe|<object|<embed/i;

const CMD_INJECTION_PATTERN =
  /(?:;|\|\||&&|\|)\s*(?:cat|ls|rm|wget|curl|sh|bash|nc|whoami|chmod|chown)\b/i;

function hasTagWithAttrMarker(
  lower: string,
  tagPrefix: string,
  marker: string,
): boolean {
  let from = 0;
  let gt = -2;
  let hit = -2;
  while (from < lower.length) {
    const start = lower.indexOf(tagPrefix, from);
    if (start === -1) return false;
    const after = start + tagPrefix.length;
    if (gt < after) {
      gt = lower.indexOf(">", after);
      if (gt === -1) return false;
    }
    if (hit < after) {
      hit = lower.indexOf(marker, after);
      if (hit === -1) return false;
    }
    if (hit < gt) return true;
    from = after;
  }
  return false;
}

function hasXssPattern(s: string): boolean {
  if (XSS_PATTERN.test(s)) return true;
  if (!s.includes("<")) return false;
  const lower = s.toLowerCase();
  return (
    hasTagWithAttrMarker(lower, "<svg", "on") ||
    hasTagWithAttrMarker(lower, "<img", "onerror")
  );
}

function hasCmdInjectionPattern(s: string): boolean {
  const tmplIdx = s.indexOf("${");
  if (tmplIdx !== -1 && s.includes("}", tmplIdx + 2)) {
    return true;
  }
  return CMD_INJECTION_PATTERN.test(s);
}

function incrementSecurityIssue(
  issueMap: Map<string, SecurityIssueRecord>,
  type: string,
  key: string,
): void {
  const mapKey = `${type}:${key}`;
  const existing = issueMap.get(mapKey);
  if (existing) {
    existing.count++;
    return;
  }
  issueMap.set(mapKey, { type, key, count: 1 });
}

function checkSecurityString(
  issueMap: Map<string, SecurityIssueRecord>,
  value: string,
  key: string,
  propKey?: string,
): void {
  if (
    SQL_INJECTION_PATTERN.test(value) ||
    (propKey !== undefined && SQL_INJECTION_PATTERN.test(propKey))
  ) {
    incrementSecurityIssue(issueMap, "sql_injection_pattern", key);
  }
  if (
    hasXssPattern(value) ||
    (propKey !== undefined && hasXssPattern(propKey))
  ) {
    incrementSecurityIssue(issueMap, "xss_pattern", key);
  }
  if (
    hasCmdInjectionPattern(value) ||
    (propKey !== undefined && hasCmdInjectionPattern(propKey))
  ) {
    incrementSecurityIssue(issueMap, "cmd_injection_pattern", key);
  }
}

function scanJsonSecurityNode(
  issueMap: Map<string, SecurityIssueRecord>,
  obj: unknown,
  path: string,
): void {
  if (typeof obj === "string") {
    checkSecurityString(issueMap, obj, path);
    return;
  }
  if (typeof obj !== "object" || obj === null) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const item: unknown = obj[i];
      if (typeof item === "string") {
        checkSecurityString(issueMap, item, `${path}[${i}]`);
      } else if (typeof item === "object" && item !== null) {
        scanJsonSecurityNode(issueMap, item, `${path}[${i}]`);
      }
    }
    return;
  }
  if (!isRecord(obj)) return;

  for (const key in obj) {
    if (!Object.hasOwn(obj, key)) continue;
    const value = obj[key];
    const currentPath = path === "$" ? `$.${key}` : `${path}.${key}`;
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      incrementSecurityIssue(issueMap, "sensitive_key", currentPath);
    }
    if (typeof value === "string") {
      checkSecurityString(issueMap, value, currentPath, key);
      continue;
    }
    checkSecurityString(issueMap, key, currentPath);
    if (typeof value === "object" && value !== null) {
      scanJsonSecurityNode(issueMap, value, currentPath);
    }
  }
}

function scanSecurityRow(
  row: Record<string, unknown>,
  issueMap: Map<string, SecurityIssueRecord>,
): void {
  const jsonData = row["json_data"];
  const isValid = row["is_valid"];
  const rawData = row["raw_data"];
  const rawType = row["raw_type"];

  if (
    isValid === 0 &&
    rawData !== null &&
    rawData !== undefined &&
    (rawType === undefined || rawType === "text" || rawType === "blob")
  ) {
    incrementSecurityIssue(issueMap, "malformed_json", "_global");
    return;
  }
  if (jsonData === null || jsonData === undefined) return;

  let parsed: unknown;
  try {
    parsed = typeof jsonData === "string" ? JSON.parse(jsonData) : jsonData;
  } catch (rowError: unknown) {
    const isTooDeep =
      rowError instanceof Error &&
      rowError.message === "Maximum call stack size exceeded";
    incrementSecurityIssue(
      issueMap,
      "malformed_json",
      isTooDeep ? "_too_deep" : "_parse_error",
    );
    return;
  }

  try {
    scanJsonSecurityNode(issueMap, parsed, "$");
  } catch (rowError: unknown) {
    const isTooDeep =
      rowError instanceof Error &&
      rowError.message === "Maximum call stack size exceeded";
    incrementSecurityIssue(
      issueMap,
      "malformed_json",
      isTooDeep ? "_too_deep" : "_scan_error",
    );
  }
}

export async function scanSecurityRowsInBatches(
  rows: Record<string, unknown>[],
): Promise<SecurityIssueRecord[]> {
  const issueMap = new Map<string, SecurityIssueRecord>();
  const CHUNK_SIZE = 500;
  const chunks: Record<string, unknown>[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    chunks.push(rows.slice(i, i + CHUNK_SIZE));
  }

  await chunks.reduce<Promise<void>>(async (chain, chunk, chunkIdx) => {
    await chain;
    if (chunkIdx > 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    for (const row of chunk) {
      scanSecurityRow(row, issueMap);
    }
  }, Promise.resolve());

  return [...issueMap.values()];
}
