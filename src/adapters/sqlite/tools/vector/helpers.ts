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
  let dotProd = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const aVal = a[i] ?? 0;
    const bVal = b[i] ?? 0;
    dotProd += aVal * bVal;
    normA += aVal * aVal;
    normB += bVal * bVal;
  }
  const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
  return magnitude === 0 ? 0 : dotProd / magnitude;
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const aVal = a[i] ?? 0;
    const bVal = b[i] ?? 0;
    const diff = aVal - bVal;
    sum += diff * diff;
  }
  return Math.sqrt(sum);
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

export function normalizeVector(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  if (norm === 0 || Number.isNaN(norm) || !Number.isFinite(norm)) return v;
  return v.map((x) => x / norm);
}

export function parseVector(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map(Number);
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map(Number);
      }
    } catch {
      // Not valid JSON
    }
  }
  if (value instanceof Float32Array || value instanceof Float64Array) {
    return Array.from(value);
  }
  if (value !== null && typeof value === "object" && (Buffer.isBuffer(value) || value instanceof Uint8Array)) {
    // Try to parse as JSON string first
    try {
      const str = new TextDecoder().decode(value);
      const parsed: unknown = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map(Number);
      }
    } catch {
      // Try to read as Float32Array (sqlite-vss format)
      try {
        // Need to ensure the buffer is aligned or copy it
        const buffer = value instanceof Uint8Array ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : value;
        const floatArray = new Float32Array(buffer);
        if (floatArray.length > 0) {
          return Array.from(floatArray);
        }
      } catch {
        // Ignore
      }
    }
  }
  
  throw new DbMcpError(
    "Invalid vector format",
    "VECTOR_INVALID",
    ErrorCategory.VALIDATION,
  );
}
