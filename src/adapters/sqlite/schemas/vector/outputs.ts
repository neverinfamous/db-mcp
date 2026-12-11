/**
 * Vector/Semantic Search Tool Output Schemas (10 output schemas)
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

export const VectorStoreOutputSchema = z
  .object({
    success: z.boolean(),
    id: z.union([z.string(), z.number()]).optional(),
    dimensions: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorBatchStoreOutputSchema = z
  .object({
    success: z.boolean(),
    stored: z.number().optional(),
    dimensions: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorGetOutputSchema = z
  .object({
    success: z.boolean(),
    id: z.union([z.string(), z.number()]).optional(),
    dimensions: z.number().optional(),
    vector: z.array(z.number()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const VectorSearchResultSchema = z
  .object({
    _similarity: z.number(),
    _distance: z.number().optional(),
  })
  .loose();

export const VectorSearchOutputSchema = z
  .object({
    success: z.boolean(),
    metric: z.string().optional(),
    count: z.number().optional(),
    rows: z.array(VectorSearchResultSchema).optional(),
    skipped: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorDeleteOutputSchema = z
  .object({
    success: z.boolean(),
    deleted: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorCountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const MagnitudeStatsSchema = z.object({
  min: z.number(),
  max: z.number(),
  avg: z.number(),
});

export const VectorStatsOutputSchema = z
  .object({
    success: z.boolean(),
    sampleSize: z.number().optional(),
    dimensions: z.number().optional(),
    magnitudeStats: MagnitudeStatsSchema.optional(),
    count: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorDimensionsOutputSchema = z
  .object({
    success: z.boolean(),
    dimensions: z.number().nullable().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorNormalizeOutputSchema = z
  .object({
    success: z.boolean(),
    original: z.array(z.number()).optional(),
    normalized: z.array(z.number()).optional(),
    originalMagnitude: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const VectorDistanceOutputSchema = z
  .object({
    success: z.boolean(),
    metric: z.string().optional(),
    distance: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
