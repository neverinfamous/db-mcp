/**
 * SQL Value and Identifier Formatting Helpers for Dump
 */

import type fs from "node:fs";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";

export async function writeToStream(
  stream: fs.WriteStream,
  chunk: string,
  getStreamError: () => Error | null,
): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject): void => {
    const err = getStreamError();
    if (err) {
      reject(err);
      return;
    }
    const cleanup = (): void => {
      stream.removeListener("drain", onDrain);
      stream.removeListener("error", onError);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (e: Error): void => {
      cleanup();
      reject(e);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

export function hasTrailingLineComment(sql: string): boolean {
  const withoutLiteralsAndBlocks = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`(?:[^`]|``)*`|\/\*[\s\S]*?\*\//g,
    "",
  );
  return /--[^\r\n]*$/.test(withoutLiteralsAndBlocks);
}

export function quoteColumnIdentifier(name: string): string {
  if (name === "") return '""';
  return quoteSingleIdentifier(name);
}

function escapeSqlString(str: string): string {
  if (!str.includes("\0")) {
    return "'" + str.replace(/'/g, "''") + "'";
  }
  const parts = str.split("\0");
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      tokens.push("char(0)");
    }
    const part = parts[i];
    if (part !== undefined && part.length > 0) {
      tokens.push("'" + part.replace(/'/g, "''") + "'");
    }
  }
  return tokens.join(" || ");
}

export function formatSqlValue(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") {
    if (Number.isNaN(val)) return "NULL";
    if (val === Infinity) return "1e999";
    if (val === -Infinity) return "-1e999";
    return val.toString();
  }
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "boolean") return val ? "1" : "0";
  if (typeof val === "string") return escapeSqlString(val);
  if (typeof val === "object") {
    if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
      return `x'${Buffer.from(val).toString("hex")}'`;
    }
    if (ArrayBuffer.isView(val)) {
      return `x'${Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("hex")}'`;
    }
    if (val instanceof ArrayBuffer) {
      return `x'${Buffer.from(val).toString("hex")}'`;
    }
    return escapeSqlString(JSON.stringify(val));
  }
  return escapeSqlString("");
}
