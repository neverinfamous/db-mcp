import type { FtsRankRow, VectorScoreRow } from "./hybrid-search-helpers.js";
import type { ResolvedHybridSearchContext } from "./hybrid-search-resolution.js";

interface CombinedRrfEntry {
  id: number | string;
  rrfScore: number;
  ftsRank: number | null;
  vectorSimilarity: number | null;
}

function getOrInitCombinedEntry(
  combined: Map<number | string, CombinedRrfEntry>,
  id: number | string,
): CombinedRrfEntry {
  const existing = combined.get(id);
  if (existing !== undefined) {
    return existing;
  }
  const created: CombinedRrfEntry = {
    id,
    rrfScore: 0,
    ftsRank: null,
    vectorSimilarity: null,
  };
  combined.set(id, created);
  return created;
}

export function mergeHybridRrfResults(
  textResults: FtsRankRow[],
  vectorResults: VectorScoreRow[],
  ctx: ResolvedHybridSearchContext,
): {
  matchCount: number;
  results: {
    rowid: number | string;
    rrfScore: number;
    ftsRank: number | null;
    vectorSimilarity: number | null;
  }[];
} {
  const combined = new Map<number | string, CombinedRrfEntry>();
  const k = ctx.input.rrfK;

  if (ctx.ftsWeight > 0) {
    for (const f of textResults) {
      const entry = getOrInitCombinedEntry(combined, f.id);
      entry.ftsRank = f.rank;
      entry.rrfScore += ctx.ftsWeight / (k + f.rank);
    }
  }

  for (const v of vectorResults) {
    const entry =
      ctx.vectorWeight > 0
        ? getOrInitCombinedEntry(combined, v.id)
        : combined.get(v.id);
    if (entry === undefined) continue;
    entry.vectorSimilarity = v.score;
    if (ctx.vectorWeight > 0) {
      entry.rrfScore += ctx.vectorWeight / (k + v.rank);
    }
  }

  if (ctx.ftsWeight === 0 && textResults.length > 0) {
    for (const f of textResults) {
      const entry = combined.get(f.id);
      if (entry !== undefined) {
        entry.ftsRank = f.rank;
      }
    }
  }

  const offset = ctx.input.offset ?? 0;
  const sortedCombined = Array.from(combined.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(offset, offset + ctx.input.limit)
    .map((r) => {
      const rawSim =
        r.vectorSimilarity !== null
          ? Math.abs(r.vectorSimilarity) < 1e290
            ? Math.round(r.vectorSimilarity * 10000) / 10000
            : r.vectorSimilarity
          : null;
      return {
        rowid: r.id,
        rrfScore: Math.round(r.rrfScore * 10000) / 10000,
        ftsRank: r.ftsRank,
        vectorSimilarity:
          rawSim !== null && Object.is(rawSim, -0) ? 0 : rawSim,
      };
    });

  return { matchCount: combined.size, results: sortedCombined };
}
