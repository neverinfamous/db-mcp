/**
 * Vector Math Helpers
 *
 * Pure math functions for vector similarity and distance calculations.
 */

import { DbMcpError, ErrorCategory } from "../../../../utils/errors/index.js";

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  const normA = vectorMagnitude(a);
  const normB = vectorMagnitude(b);
  if (
    normA === 0 ||
    normB === 0 ||
    !Number.isFinite(normA) ||
    !Number.isFinite(normB)
  ) {
    return 0;
  }
  let dotProd = 0;
  for (let i = 0; i < a.length; i++) {
    dotProd += ((a[i] ?? 0) / normA) * ((b[i] ?? 0) / normB);
  }
  return Math.max(-1, Math.min(1, dotProd));
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (diff > max) max = diff;
  }
  if (max === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const scaled = ((a[i] ?? 0) - (b[i] ?? 0)) / max;
    sum += scaled * scaled;
  }
  return max * Math.sqrt(sum);
}

export function dotProduct(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

export function vectorMagnitude(v: number[]): number {
  let max = 0;
  for (const val of v) {
    const abs = Math.abs(val ?? 0);
    if (abs > max) max = abs;
  }
  if (max === 0) return 0;
  
  let sum = 0;
  for (const val of v) {
    const scaled = (val ?? 0) / max;
    sum += scaled * scaled;
  }
  return max * Math.sqrt(sum);
}

export function normalizeVector(v: number[]): number[] {
  let max = 0;
  for (const val of v) {
    const abs = Math.abs(val ?? 0);
    if (abs > max) max = abs;
  }
  if (max === 0) return v;

  let sum = 0;
  for (const val of v) {
    const scaled = (val ?? 0) / max;
    sum += scaled * scaled;
  }

  const sqrtSum = Math.sqrt(sum);
  if (sqrtSum === 0 || Number.isNaN(sqrtSum)) return v;

  return v.map((val) => ((val ?? 0) / max) / sqrtSum);
}

const strictNum = (n: unknown): number => {
  if (typeof n === 'number') return n;
  if (typeof n === 'string' && n.trim() !== '') return Number(n);
  return NaN;
};

export function parseVector(value: unknown): number[] {
  let result: number[] | undefined;

  if (Array.isArray(value)) {
    result = value.map(strictNum);
  } else if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        result = parsed.map(strictNum);
      }
    } catch {
      // Not valid JSON
    }
  } else if (value instanceof Float32Array || value instanceof Float64Array) {
    result = Array.from(value);
  } else if (value !== null && typeof value === "object" && ((typeof Buffer !== "undefined" && Buffer.isBuffer(value)) || value instanceof Uint8Array)) {
    let str = "";
    try {
      str = new TextDecoder().decode(value);
      const parsed: unknown = JSON.parse(str);
      if (Array.isArray(parsed)) {
        result = parsed.map(strictNum);
      }
    } catch {
      if (str) {
        const isPrintableAscii = /^[\x20-\x7E]*$/.test(str);
        if (isPrintableAscii && !str.includes("\uFFFD")) {
          throw new DbMcpError("Invalid vector format", "VECTOR_INVALID", ErrorCategory.VALIDATION);
        }
      }
      try {
        const buffer = value instanceof Uint8Array ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : (value as unknown as ArrayBufferLike);
        const floatArray = new Float32Array(buffer);
        if (floatArray.length > 0) {
          result = Array.from(floatArray);
        }
      } catch {
        // Ignore
      }
    }
  }

  if (result !== undefined) {
    if (result.length === 0) {
      throw new DbMcpError("Invalid vector format: vector cannot be empty", "VECTOR_INVALID", ErrorCategory.VALIDATION);
    }
    if (result.some(n => Number.isNaN(n) || !Number.isFinite(n))) {
      throw new DbMcpError("Invalid vector format: contains non-finite numbers", "VECTOR_INVALID", ErrorCategory.VALIDATION);
    }
    return result;
  }
  
  throw new DbMcpError(
    "Invalid vector format",
    "VECTOR_INVALID",
    ErrorCategory.VALIDATION,
  );
}
