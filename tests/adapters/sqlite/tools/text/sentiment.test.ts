/**
 * Text Sentiment Analysis Tool Tests
 *
 * Tests for sqlite_text_sentiment — pure JS keyword-based sentiment analysis.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type SentimentResult = {
  success: boolean;
  sentiment: string;
  score: number;
  positiveCount: number;
  negativeCount: number;
  confidence: string;
  matchedPositive?: string[];
  matchedNegative?: string[];
  error?: string;
  code?: string;
};

describe("Text Sentiment Tool", () => {
  let adapter: TestAdapter;
  let sentimentTool: (params: unknown) => Promise<unknown>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    const tools = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const tool = tools.find((t) => t.name === "sqlite_text_sentiment");

    if (!tool) throw new Error("sqlite_text_sentiment tool not found");
    sentimentTool = (params) => tool.handler(params, context as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sentiment classification", () => {
    it("should classify very positive text", async () => {
      const result = (await sentimentTool({
        text: "This is amazing, wonderful, fantastic, and absolutely brilliant!",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("very_positive");
      expect(result.score).toBeGreaterThan(2);
      expect(result.positiveCount).toBeGreaterThan(0);
      expect(result.negativeCount).toBe(0);
    });

    it("should classify positive text", async () => {
      const result = (await sentimentTool({
        text: "This product is good and helpful.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("positive");
      expect(result.score).toBeGreaterThan(0);
      expect(result.score).toBeLessThanOrEqual(2);
    });

    it("should classify neutral text", async () => {
      const result = (await sentimentTool({
        text: "The weather is clear today with some clouds.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("neutral");
      expect(result.score).toBe(0);
    });

    it("should classify negative text", async () => {
      const result = (await sentimentTool({
        text: "This is a terrible experience.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("negative");
      expect(result.score).toBeLessThan(0);
    });

    it("should classify very negative text", async () => {
      const result = (await sentimentTool({
        text: "This is terrible, awful, horrible, and completely useless!",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("very_negative");
      expect(result.score).toBeLessThan(-2);
    });

    it("should classify mixed sentiment as balanced", async () => {
      const result = (await sentimentTool({
        text: "The product is great but the service was terrible.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("neutral");
      expect(result.positiveCount).toBeGreaterThan(0);
      expect(result.negativeCount).toBeGreaterThan(0);
    });
  });

  describe("confidence levels", () => {
    it("should return low confidence for few matches", async () => {
      const result = (await sentimentTool({
        text: "This is good.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.confidence).toBe("low");
    });

    it("should return medium confidence for moderate matches", async () => {
      const result = (await sentimentTool({
        text: "This is good and great.",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.confidence).toBe("medium");
    });

    it("should return high confidence for many matches", async () => {
      const result = (await sentimentTool({
        text: "This is amazing, wonderful, fantastic, and absolutely brilliant!",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.confidence).toBe("high");
    });
  });

  describe("returnWords option", () => {
    it("should not include matched words by default", async () => {
      const result = (await sentimentTool({
        text: "This product is amazing and wonderful!",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.matchedPositive).toBeUndefined();
      expect(result.matchedNegative).toBeUndefined();
    });

    it("should include matched words when returnWords is true", async () => {
      const result = (await sentimentTool({
        text: "This product is amazing and wonderful!",
        returnWords: true,
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.matchedPositive).toBeDefined();
      expect(result.matchedPositive).toContain("amazing");
      expect(result.matchedPositive).toContain("wonderful");
      expect(result.matchedNegative).toEqual([]);
    });

    it("should include both positive and negative matched words", async () => {
      const result = (await sentimentTool({
        text: "Great service but slow delivery",
        returnWords: true,
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.matchedPositive).toContain("great");
      expect(result.matchedNegative).toContain("slow");
    });
  });

  describe("edge cases", () => {
    it("should handle single word text", async () => {
      const result = (await sentimentTool({
        text: "excellent",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("positive");
      expect(result.score).toBe(1);
    });

    it("should handle empty text without failing", async () => {
      const result = (await sentimentTool({
        text: "",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("neutral");
      expect(result.score).toBe(0);
    });

    it("should handle whitespace-only text without failing", async () => {
      const result = (await sentimentTool({
        text: "   ",
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("neutral");
      expect(result.score).toBe(0);
    });

    it("should handle text with punctuation", async () => {
      const result = (await sentimentTool({
        text: "Wow! This is amazing!!! Truly wonderful.",
        returnWords: true,
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.matchedPositive).toContain("amazing");
      expect(result.matchedPositive).toContain("wonderful");
    });

    it("should be case-insensitive", async () => {
      const result = (await sentimentTool({
        text: "AMAZING WONDERFUL FANTASTIC",
        returnWords: true,
      })) as SentimentResult;

      expect(result.success).toBe(true);
      expect(result.sentiment).toBe("very_positive");
      expect(result.matchedPositive).toContain("amazing");
    });
  });

  describe("table mode", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE feedback (id INTEGER PRIMARY KEY, msg TEXT, tags JSON)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO feedback (id, msg, tags) VALUES 
          (1, 'amazing product', '["a"]'),
          (2, 'terrible experience', '["b"]'),
          (3, '', '["c"]')`,
        [],
      );
    });

    afterEach(async () => {
      await adapter.executeWriteQuery(`DROP TABLE feedback`, []);
    });

    it("should process all rows in a table", async () => {
      const result = (await sentimentTool({
        table: "feedback",
        column: "msg",
        limit: 10,
      })) as any;

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
      expect(result.results.length).toBe(3);

      const res1 = result.results.find((r: any) => r.rowid === 1);
      expect(res1.sentiment).toBe("positive");

      const res2 = result.results.find((r: any) => r.rowid === 2);
      expect(res2.sentiment).toBe("negative");

      const res3 = result.results.find((r: any) => r.rowid === 3);
      expect(res3.sentiment).toBe("neutral");
    });

    it("should support where clauses in table mode", async () => {
      const result = (await sentimentTool({
        table: "feedback",
        column: "msg",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        limit: 10,
      })) as any;

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.results[0].rowid).toBe(1);
      expect(result.results[0].sentiment).toBe("positive");
    });

    it("should require both table and column", async () => {
      const result = (await sentimentTool({
        table: "feedback",
      })) as any;

      expect(result.success).toBe(false);
      expect(result.error).toContain(
        "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
      );
    });

    it("should handle null and JSON values in table gracefully", async () => {
      const result = (await sentimentTool({
        table: "feedback",
        column: "tags",
        limit: 10,
      })) as Record<string, unknown>;

      expect(result["success"]).toBe(true);
      expect(result["rowCount"]).toBe(3);
      const results = result["results"] as Array<Record<string, unknown>>;
      expect(results[0]?.["sentiment"]).toBe("neutral");
    });

    it("should reject mixed text + table or text + column", async () => {
      const res1 = (await sentimentTool({
        text: "good",
        table: "feedback",
      })) as Record<string, unknown>;
      expect(res1["success"]).toBe(false);
      expect(res1["code"]).toBe("VALIDATION_ERROR");

      const res2 = (await sentimentTool({
        text: "good",
        column: "msg",
      })) as Record<string, unknown>;
      expect(res2["success"]).toBe(false);
      expect(res2["code"]).toBe("VALIDATION_ERROR");
    });

    it("should reject empty conditions array and whitespace whereClause", async () => {
      const res1 = (await sentimentTool({
        table: "feedback",
        column: "msg",
        conditions: [],
      })) as Record<string, unknown>;
      expect(res1["success"]).toBe(false);
      expect(res1["code"]).toBe("VALIDATION_ERROR");

      const res2 = (await sentimentTool({
        table: "feedback",
        column: "msg",
        whereClause: "   ",
      })) as Record<string, unknown>;
      expect(res2["success"]).toBe(false);
      expect(res2["code"]).toBe("VALIDATION_ERROR");
    });

    it("should support offset and parameter aliases (name, col, words)", async () => {
      const res = (await sentimentTool({
        name: "feedback",
        col: "msg",
        words: true,
        limit: 1,
        offset: 1,
      })) as Record<string, unknown>;
      expect(res["success"]).toBe(true);
      expect(res["rowCount"]).toBe(1);
      const results = res["results"] as Array<Record<string, unknown>>;
      expect(results[0]?.["rowid"]).toBe(2);
      expect(results[0]?.["matchedNegative"]).toContain("terrible");
    });

    it("should handle shadowed rowid, WITHOUT ROWID composite/blob PKs, dotted names, and JSONB", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE shadow_sent (rowid TEXT, msg TEXT)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO shadow_sent (rowid, msg) VALUES ('user_shadow', 'great wonderful')`,
        [],
      );
      const shadowRes = (await sentimentTool({
        table: "shadow_sent",
        column: "msg",
      })) as Record<string, unknown>;
      expect(shadowRes["success"]).toBe(true);
      const shadowRows = shadowRes["results"] as Array<Record<string, unknown>>;
      expect(typeof shadowRows[0]?.["rowid"]).toBe("number");
      await adapter.executeWriteQuery(`DROP TABLE shadow_sent`, []);

      await adapter.executeWriteQuery(
        `CREATE TABLE wr_comp (k1 TEXT, k2 INT, msg TEXT, PRIMARY KEY (k1, k2)) WITHOUT ROWID`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO wr_comp VALUES ('a', 1, 'amazing fantastic')`,
        [],
      );
      const wrRes = (await sentimentTool({
        table: "wr_comp",
        column: "msg",
      })) as Record<string, unknown>;
      expect(wrRes["success"]).toBe(true);
      const wrRows = wrRes["results"] as Array<Record<string, unknown>>;
      expect(wrRows[0]?.["rowid"]).toBe('["a",1]');
      await adapter.executeWriteQuery(`DROP TABLE wr_comp`, []);

      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.sent" (id INTEGER PRIMARY KEY, "dot.col" TEXT, jb BLOB)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.sent" VALUES (1, 'excellent great', jsonb('{"review":"great excellent"}'))`,
        [],
      );
      const dotRes = (await sentimentTool({
        table: "dot.sent",
        column: "dot.sent.dot.col",
        conditions: [
          { column: "dot.col", operator: "LIKE", value: "%excellent%" },
        ],
      })) as Record<string, unknown>;
      expect(dotRes["success"]).toBe(true);
      expect(dotRes["rowCount"]).toBe(1);

      const dotColOnlyQuoted = (await sentimentTool({
        column: '"dot.sent"."dot.col"',
      })) as Record<string, unknown>;
      expect(dotColOnlyQuoted["success"]).toBe(true);
      expect(dotColOnlyQuoted["rowCount"]).toBe(1);

      const dotColOnlySchemaQuoted = (await sentimentTool({
        column: 'main."dot.sent"."dot.col"',
      })) as Record<string, unknown>;
      expect(dotColOnlySchemaQuoted["success"]).toBe(true);
      expect(dotColOnlySchemaQuoted["rowCount"]).toBe(1);

      const jbRes = (await sentimentTool({
        table: "dot.sent",
        column: "jb",
        returnWords: true,
      })) as Record<string, unknown>;
      expect(jbRes["success"]).toBe(true);
      const jbRows = jbRes["results"] as Array<Record<string, unknown>>;
      expect(jbRows[0]?.["sentiment"]).toBe("positive");
      expect(jbRows[0]?.["matchedPositive"]).toContain("great");
      await adapter.executeWriteQuery(`DROP TABLE "dot.sent"`, []);
    });

    it("should split hyphenated, dashed, and underscore-joined words and handle empty canonical + valid alias", async () => {
      const textRes = (await sentimentTool({
        text: "great-looking love\u2014hate good\u2013bad very_good",
        returnWords: true,
      })) as SentimentResult;
      expect(textRes.success).toBe(true);
      expect(textRes.matchedPositive).toEqual(
        expect.arrayContaining(["great", "love", "good"]),
      );
      expect(textRes.matchedNegative).toEqual(
        expect.arrayContaining(["hate", "bad"]),
      );

      // Direct MCP rejects blank canonical overrides (no fallback to aliases)
      const directBlankCanonicalRes = (await sentimentTool({
        table: "",
        tableName: "  feedback  ",
        column: "   ",
        col: "  msg  ",
        maxRows: 1,
        skip: 1,
      })) as Record<string, unknown>;
      expect(directBlankCanonicalRes["success"]).toBe(false);
      expect(directBlankCanonicalRes["code"]).toBe("VALIDATION_ERROR");

      // Code Mode retains empty canonical + valid alias fallback
      const rawSentimentDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_text_sentiment");
      expect(rawSentimentDef).toBeDefined();
      const aliasRes = (await rawSentimentDef?.handler(
        {
          table: "",
          tableName: "  feedback  ",
          column: "   ",
          col: "  msg  ",
          maxRows: 1,
          skip: 1,
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as Record<string, unknown>;
      expect(aliasRes["success"]).toBe(true);
      expect(aliasRes["rowCount"]).toBe(1);

      const dotColOnlyRes = (await sentimentTool({
        column: "main.feedback.msg",
        maxRows: 2,
        returnWords: true,
      })) as Record<string, unknown>;
      expect(dotColOnlyRes["success"]).toBe(true);
      expect(dotColOnlyRes["rowCount"]).toBe(2);

      const { createSqliteApi } = await import(
        "../../../../../src/codemode/api.js"
      );
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const mixedSent = await textApi["sentiment"]?.("feedback", {
        column: "msg",
        returnWords: true,
      });
      expect(mixedSent?.["success"]).toBe(true);
      expect(mixedSent?.["rowCount"]).toBe(3);

      await adapter.executeWriteQuery(
        `CREATE TABLE sent_cond (name TEXT, text TEXT, bio TEXT)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO sent_cond VALUES ('Alice', 'good', 'wonderful'), ('Bob', 'bad', 'terrible')`,
        [],
      );
      const condNameSent = await textApi["sentiment"]?.("sent_cond", "bio", { name: "Alice" });
      expect(condNameSent?.["rowCount"]).toBe(1);
      const condTextSent = await textApi["sentiment"]?.("sent_cond", "bio", { text: "good" });
      expect(condTextSent?.["rowCount"]).toBe(1);
      await adapter.executeWriteQuery(`DROP TABLE sent_cond`, []);

      const unsafeSent = await textApi["sentiment"]?.("feedback", "msg", "1=1; DROP TABLE x");
      expect(unsafeSent?.["success"]).toBe(false);

      const posFts = await textApi["ftsCreate"]?.("standalone_fts", "title, body", "porter", "none", 0);
      expect(posFts?.["success"]).toBe(true);
      const posSingleColFts = await textApi["ftsCreate"]?.("single_col_fts", "title", {
        tokenize: "porter",
        columnsize: false,
      });
      expect(posSingleColFts?.["success"]).toBe(true);

      const posSearchStrCol = await textApi["ftsSearch"]?.("standalone_fts", "*", "title, body");
      expect(posSearchStrCol?.["success"]).toBe(true);

      // Numeric/string 1/0 returnWords in positional standalone text sentiment
      const numBoolSent = await textApi["sentiment"]?.("Great product!", 1);
      expect(numBoolSent?.["success"]).toBe(true);
      expect(numBoolSent?.["matchedPositive"]).toContain("great");

      const strBoolSent = await textApi["sentiment"]?.("Great product!", "1");
      expect(strBoolSent?.["success"]).toBe(true);
      expect(strBoolSent?.["matchedPositive"]).toContain("great");

      // Explicit schema + 2-part dotted column when shadowed by temp table
      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE feedback (id INTEGER PRIMARY KEY, msg TEXT)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.feedback VALUES (1, 'bad terrible awful')`,
        [],
      );
      const mainDottedSent = (await sentimentTool({
        schema: "main",
        column: "feedback.msg",
        limit: 1,
      })) as Record<string, unknown>;
      expect(mainDottedSent["success"]).toBe(true);
      const mainDottedRows = mainDottedSent["results"] as Array<Record<string, unknown>>;
      expect(mainDottedRows[0]?.["sentiment"]).toBe("positive");
      await adapter.executeWriteQuery(`DROP TABLE temp.feedback`, []);

      // Outer-quoted 3-part column reference and empty schema with 2-part column
      const outerQuoted3Part = (await sentimentTool({
        table: "feedback",
        column: '"main.feedback.msg"',
      })) as Record<string, unknown>;
      expect(outerQuoted3Part["success"]).toBe(true);
      expect(outerQuoted3Part["rowCount"]).toBe(3);

      const emptySchema2Part = (await sentimentTool({
        column: "feedback.msg",
        schema: "",
      })) as Record<string, unknown>;
      expect(emptySchema2Part["success"]).toBe(false);

      // Schema-first Code Mode positional signatures (including attached DB)
      const schemaOpt2Arg = await textApi["sentiment"]?.("main", {
        table: "feedback",
        column: "msg",
      });
      expect(schemaOpt2Arg?.["success"]).toBe(true);
      expect(schemaOpt2Arg?.["rowCount"]).toBe(3);

      const schemaTblOpt3Arg = await textApi["sentiment"]?.("main", "feedback", {
        column: "msg",
        limit: 2,
      });
      expect(schemaTblOpt3Arg?.["success"]).toBe(true);
      expect(schemaTblOpt3Arg?.["rowCount"]).toBe(2);

      await adapter.executeScript(`ATTACH DATABASE ':memory:' AS aux_sent`);
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_sent.aux_fb (id INTEGER PRIMARY KEY, msg TEXT)`,
        [],
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_sent.aux_fb VALUES (1, 'amazing wonderful')`,
        [],
      );
      const auxPosSent = await textApi["sentiment"]?.("aux_sent", "aux_fb", "msg", true);
      expect(auxPosSent?.["success"]).toBe(true);
      expect(auxPosSent?.["rowCount"]).toBe(1);

      const auxOptSent = await textApi["sentiment"]?.("aux_sent", "aux_fb", {
        column: "msg",
      });
      expect(auxOptSent?.["success"]).toBe(true);
      expect(auxOptSent?.["rowCount"]).toBe(1);

      // Swapped (table, schema, column) positional arguments on attached DB
      const auxSwappedSent = await textApi["sentiment"]?.(
        "aux_fb",
        "aux_sent",
        "msg",
        1n,
        1n,
        0n,
      );
      expect(auxSwappedSent?.["success"]).toBe(true);
      expect(auxSwappedSent?.["rowCount"]).toBe(1);

      // Single-element Set / Array column & columns aliases + BigInt returnWords
      const setColSent = await textApi["sentiment"]?.({
        schema: "aux_sent",
        table: "aux_fb",
        columns: new Set(["msg"]),
        returnWords: 1n,
      });
      expect(setColSent?.["success"]).toBe(true);
      expect(setColSent?.["rowCount"]).toBe(1);

      const bigIntBoolStandalone = await textApi["sentiment"]?.(
        "amazing wonderful",
        1n,
      );
      expect(bigIntBoolStandalone?.["success"]).toBe(true);
      expect(bigIntBoolStandalone?.["matchedPositive"]).toContain("amazing");

      // Outer-quoted 2-part/3-part column without table & omitted-column table="table.col"
      const outerQuoted2PartOnly = await textApi["sentiment"]?.({
        column: '"feedback.msg"',
      });
      expect(outerQuoted2PartOnly?.["success"]).toBe(true);
      expect(outerQuoted2PartOnly?.["rowCount"]).toBe(3);

      const outerQuoted3PartOnly = await textApi["sentiment"]?.({
        column: '"main.feedback.msg"',
      });
      expect(outerQuoted3PartOnly?.["success"]).toBe(true);
      expect(outerQuoted3PartOnly?.["rowCount"]).toBe(3);

      const omittedColTable2Part = await textApi["sentiment"]?.({
        table: "feedback.msg",
      });
      expect(omittedColTable2Part?.["success"]).toBe(true);
      expect(omittedColTable2Part?.["rowCount"]).toBe(3);

      const omittedColTable3Part = await textApi["sentiment"]?.({
        table: "aux_sent.aux_fb.msg",
      });
      expect(omittedColTable3Part?.["success"]).toBe(true);
      expect(omittedColTable3Part?.["rowCount"]).toBe(1);

      // 2-arg positional (schema, "table.col") and swapped ("table.col", schema)
      const schemaDottedCol = await textApi["sentiment"]?.("aux_sent", "aux_fb.msg");
      expect(schemaDottedCol?.["success"]).toBe(true);
      expect(schemaDottedCol?.["rowCount"]).toBe(1);

      const swappedDottedCol = await textApi["sentiment"]?.("aux_fb.msg", "aux_sent");
      expect(swappedDottedCol?.["success"]).toBe(true);
      expect(swappedDottedCol?.["rowCount"]).toBe(1);

      // 2-arg positional ("table.col", { limit }) & quoted boolean strings
      const dottedColOpts = await textApi["sentiment"]?.("feedback.msg", {
        limit: 2,
      });
      expect(dottedColOpts?.["success"]).toBe(true);
      expect(dottedColOpts?.["rowCount"]).toBe(2);

      const quotedBoolStandalone = await textApi["sentiment"]?.(
        "amazing wonderful",
        "'true'",
      );
      expect(quotedBoolStandalone?.["success"]).toBe(true);
      expect(quotedBoolStandalone?.["matchedPositive"]).toContain("amazing");

      const quotedBoolTableMode = await textApi["sentiment"]?.(
        "feedback",
        "msg",
        "'true'",
        2,
      );
      expect(quotedBoolTableMode?.["success"]).toBe(true);
      expect(quotedBoolTableMode?.["rowCount"]).toBe(2);

      // Set and Map positional conditions & qualified table.column 2-arg/multi-arg variants
      const setCondSent = await textApi["sentiment"]?.(
        "feedback",
        "msg",
        new Set([{ column: "id", operator: "=", value: 1 }]),
      );
      expect(setCondSent?.["success"]).toBe(true);
      expect(setCondSent?.["rowCount"]).toBe(1);

      const mapCondSent = await textApi["sentiment"]?.(
        "feedback",
        "msg",
        new Map([["id", 2]]),
      );
      expect(mapCondSent?.["success"]).toBe(true);
      expect(mapCondSent?.["rowCount"]).toBe(1);

      const qualifiedReturnWords = await textApi["sentiment"]?.(
        "aux_sent.aux_fb.msg",
        { returnWords: true },
      );
      expect(qualifiedReturnWords?.["success"]).toBe(true);
      expect(qualifiedReturnWords?.["rowCount"]).toBe(1);

      const qualifiedWhereObj = await textApi["sentiment"]?.("feedback.msg", {
        column: "id",
        operator: "=",
        value: 1,
      });
      expect(qualifiedWhereObj?.["success"]).toBe(true);
      expect(qualifiedWhereObj?.["rowCount"]).toBe(1);

      const qualifiedCondMap = await textApi["sentiment"]?.("feedback.msg", {
        id: 1,
      });
      expect(qualifiedCondMap?.["success"]).toBe(true);
      expect(qualifiedCondMap?.["rowCount"]).toBe(1);

      const qualifiedLimit = await textApi["sentiment"]?.("feedback.msg", 2);
      expect(qualifiedLimit?.["success"]).toBe(true);
      expect(qualifiedLimit?.["rowCount"]).toBe(2);

      const qualifiedWhereStr = await textApi["sentiment"]?.(
        "feedback.msg",
        "id = 1",
      );
      expect(qualifiedWhereStr?.["success"]).toBe(true);
      expect(qualifiedWhereStr?.["rowCount"]).toBe(1);

      const fieldsUint8Fts = await textApi["ftsCreate"]?.({
        tbl: "fields_u8_fts",
        fields: '["title","body"]',
        prefix: new Uint8Array([2, 3]),
        columnsize: "true",
      });
      expect(fieldsUint8Fts?.["success"]).toBe(true);

      // Single-arg tuple/Set/Map & 1-element array/Set unwrapping for sentiment
      const tupleSent = await textApi["sentiment"]?.([
        "feedback",
        "msg",
        { limit: 2 },
      ]);
      expect(tupleSent?.["success"]).toBe(true);
      expect(tupleSent?.["rowCount"]).toBe(2);

      const setTupleSent = await textApi["sentiment"]?.(
        new Set(["feedback", "msg"]),
      );
      expect(setTupleSent?.["success"]).toBe(true);
      expect(setTupleSent?.["rowCount"]).toBe(3);

      const mapSent = await textApi["sentiment"]?.(
        new Map<string, unknown>([
          ["table", "feedback"],
          ["column", "msg"],
          ["returnWords", "yes"],
          ["limit", [1]],
        ]),
      );
      expect(mapSent?.["success"]).toBe(true);
      expect(mapSent?.["rowCount"]).toBe(1);

      const propTupleSent = await textApi["sentiment"]?.({
        table: ["feedback", "msg"],
        returnWords: ["on"],
        limit: new Set([2]),
      });
      expect(propTupleSent?.["success"]).toBe(true);
      expect(propTupleSent?.["rowCount"]).toBe(2);

      // Dotted table + dotted column swapped schema & multi-dot qualified table.col
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.sent_tbl" (id INTEGER PRIMARY KEY, "my.col" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.sent_tbl" VALUES (1, 'Great amazing product')`,
      );

      const swappedDottedSent = await textApi["sentiment"]?.(
        "dot.sent_tbl",
        "main",
        "my.col",
      );
      expect(swappedDottedSent?.["success"]).toBe(true);
      expect(swappedDottedSent?.["rowCount"]).toBe(1);

      const swappedDottedOptsSent = await textApi["sentiment"]?.(
        "dot.sent_tbl",
        "main",
        { column: "my.col" },
      );
      expect(swappedDottedOptsSent?.["success"]).toBe(true);
      expect(swappedDottedOptsSent?.["rowCount"]).toBe(1);

      const multiDotQualSent = await textApi["sentiment"]?.(
        "dot.sent_tbl.my.col",
        "yes",
      );
      expect(multiDotQualSent?.["success"]).toBe(true);
      expect(multiDotQualSent?.["rowCount"]).toBe(1);

      const quotedDotQualSent = await textApi["sentiment"]?.(
        '"dot.sent_tbl"."my.col"',
        true,
      );
      expect(quotedDotQualSent?.["success"]).toBe(true);
      expect(quotedDotQualSent?.["rowCount"]).toBe(1);

      // ftsCreate swapped schema with dotted table & tuple/Set/Map unwrapping
      const swappedDottedExtFts = await textApi["ftsCreate"]?.(
        "dot.fts_adv",
        "main",
        "feedback",
        ["msg"],
      );
      expect(swappedDottedExtFts?.["success"]).toBe(true);

      const swappedDottedStandaloneFts = await textApi["ftsCreate"]?.(
        "dot.fts_standalone",
        "main",
        ["msg"],
      );
      expect(swappedDottedStandaloneFts?.["success"]).toBe(true);

      const tupleFts = await textApi["ftsCreate"]?.([
        "fts_tuple_standalone",
        ["title", "body"],
      ]);
      expect(tupleFts?.["success"]).toBe(true);

      const setTupleFts = await textApi["ftsCreate"]?.(
        new Set(["fts_set_standalone", ["title, body"]]),
      );
      expect(setTupleFts?.["success"]).toBe(true);

      const propTupleFts = await textApi["ftsCreate"]?.({
        tableName: ["main", "fts_prop_tuple"],
        columns: new Set(["title, body"]),
        createTriggers: ["yes"],
        columnsize: ["on"],
      });
      expect(propTupleFts?.["success"]).toBe(true);

      await adapter.executeScript(`DETACH DATABASE aux_sent`);
    });
  });
});
