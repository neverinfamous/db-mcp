/**
 * Text Search Tool Output Schemas
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const FuzzyMatchResultSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  value: z.string(),
  matchedToken: z.string().optional(),
  tokenDistance: z.number().optional(),
  distance: z.number(),
});

const PhoneticMatchResultSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  value: z.string(),
  phoneticCode: z.string(),
  row: z.record(z.string(), z.unknown()).optional(),
});

const SentimentResultItemSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  sentiment: z.string(),
  score: z.number(),
  confidence: z.string(),
  positiveCount: z.number(),
  negativeCount: z.number(),
  matchedPositive: z.array(z.string()).optional(),
  matchedNegative: z.array(z.string()).optional(),
});

export const FuzzySearchOutputSchema = z
  .object({
    success: z.boolean(),
    matchCount: z.number().optional(),
    tokenized: z.boolean().optional(),
    matches: z.array(FuzzyMatchResultSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const SoundexOutputSchema = z
  .object({
    success: z.boolean(),
    searchCode: z.string().optional(),
    matchCount: z.number().optional(),
    matches: z.array(PhoneticMatchResultSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const AdvancedSearchOutputSchema = z
  .object({
    success: z.boolean(),
    searchTerm: z.string().optional(),
    techniques: z.array(z.string()).optional(),
    matchCount: z.number().optional(),
    matches: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          text: z.string(),
          matchTypes: z.array(z.string()),
          bestScore: z.number(),
          bestType: z.string(),
        }),
      )
      .optional(),
    facets: z.record(z.string(), z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const HybridSearchOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    matchCount: z.number().optional(),
    results: z
      .array(
        z
          .object({
            rowid: z.union([z.number(), z.string()]).optional(),
            rrfScore: z.number().optional(),
            ftsRank: z.number().nullable().optional(),
            vectorSimilarity: z.number().nullable().optional(),
          })
          .loose(),
      )
      .optional(),
    skipped: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSentimentOutputSchema = z
  .object({
    success: z.boolean(),

    sentiment: z.string().optional(),
    score: z.number().optional(),
    confidence: z.string().optional(),
    positiveCount: z.number().optional(),
    negativeCount: z.number().optional(),
    matchedPositive: z.array(z.string()).optional(),
    matchedNegative: z.array(z.string()).optional(),

    rowCount: z.number().optional(),
    results: z.array(SentimentResultItemSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);
