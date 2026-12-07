import { describe, it, expect, vi, afterEach } from "vitest";
import { nativeExecuteRead } from "../../src/adapters/sqlite-native/native-query-executor.js";
import { hasForbiddenKeyFast } from "../../src/codemode/api-binding-helpers.js";
import { sanitizePromptArg } from "../../src/adapters/sqlite/prompts/sanitize.js";
import { unwrapCreateTableParams } from "../../src/adapters/sqlite/schemas/schema/tables-preprocess.js";
import { unwrapAlterTableParams } from "../../src/adapters/sqlite/schemas/schema/alter-table-preprocess.js";
import { validateSameDirPath } from "../../src/utils/validate-path.js";
import { normalizeTextSentiment } from "../../src/codemode/normalization/groups/text/sentiment.js";

describe("Audit Pass 149 Regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("M1: keeps PRAGMA query_only = ON when query_only appears in a comment or string literal", async () => {
    const pragmaCalls: string[] = [];
    const mockStmt = {
      reader: true,
      all: vi.fn().mockReturnValue([{ val: "query_only" }]),
      columns: vi.fn().mockReturnValue([{ name: "val", type: "TEXT" }]),
    };
    const mockDb = {
      pragma: vi.fn((arg: string) => {
        pragmaCalls.push(arg);
        if (arg === "query_only") return 0;
        return undefined;
      }),
      prepare: vi.fn().mockReturnValue(mockStmt),
    };
    const mockLog = {
      debug: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    };

    await nativeExecuteRead(
      mockDb as never,
      "/* query_only */ SELECT 'query_only' AS val",
      undefined,
      mockLog as never,
    );

    expect(pragmaCalls).toContain("query_only = ON");
    expect(pragmaCalls).not.toContain("query_only = OFF");
  });

  it("M5: hasForbiddenKeyFast rejects __proto__ nested inside Set elements and Map keys", () => {
    const poisonedObj = JSON.parse('{"__proto__": {"polluted": true}}') as Record<
      string,
      unknown
    >;
    const dirtySet = new Set([poisonedObj]);
    expect(hasForbiddenKeyFast(dirtySet)).toBe(true);

    const dirtyMap = new Map([[poisonedObj, "val"]]);
    expect(hasForbiddenKeyFast(dirtyMap)).toBe(true);

    const cleanSet = new Set([{ ok: 1 }]);
    expect(hasForbiddenKeyFast(cleanSet)).toBe(false);
  });

  it("M9: sanitizePromptArg strips C0/C1 controls and Unicode line separators", () => {
    const raw = "users\x00\x1f\x7f\x85\u2028\u2029\r\n`select`";
    const single = sanitizePromptArg(raw, {
      singleLine: true,
      escapeAllBackticks: true,
    });
    expect(single).toBe("users 'select'");
    expect(single).not.toMatch(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/);
  });

  it("L3: explicit undefined keys do not block table container unwrapping", () => {
    const wrapped = unwrapCreateTableParams({
      columns: undefined,
      table: new Map<string, unknown>([
        ["table", "items"],
        ["columns", [{ name: "id", type: "INTEGER" }]],
      ]),
    });
    expect(wrapped).toEqual({
      table: "items",
      columns: [{ name: "id", type: "INTEGER" }],
    });

    const alterWrapped = unwrapAlterTableParams({
      operation: undefined,
      table: new Map<string, unknown>([
        ["table", "items"],
        ["operation", "add_column"],
      ]),
    });
    expect(alterWrapped).toEqual({
      table: "items",
      operation: "add_column",
    });
  });

  it("L7: validateSameDirPath rejects hidden dotfiles with mixed separators", () => {
    const res = validateSameDirPath("subdir\\.hidden.db", "/tmp/main.db");
    expect(res?.valid).toBe(false);
    expect(res?.error).toContain("hidden files or dotfiles");
  });

  it("Pass 2: normalizeTextSentiment preserves Object.prototype when options contain __proto__", () => {
    const optionsWithProto = JSON.parse(
      '{"__proto__": {"polluted": true}, "limit": 5}',
    ) as Record<string, unknown>;
    const normalized = normalizeTextSentiment(
      ["items", "body", optionsWithProto],
      "sentiment",
      "text",
    );
    expect(normalized).toBeDefined();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype);
  });
});
