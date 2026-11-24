/**
 * Sequential Async Stepper Helpers
 *
 * Tail-recursive async helpers (O(1) synchronous stack) that preserve strict
 * sequential execution order without triggering `no-await-in-loop`.
 */

/**
 * Probe `items` strictly sequentially in index order until `probe` returns a
 * defined (non-undefined) value.
 */
export async function findFirstSequential<T, R>(
  items: readonly T[],
  probe: (item: T) => Promise<R | undefined>,
  index = 0,
): Promise<R | undefined> {
  if (index >= items.length) {
    return undefined;
  }
  const item = items[index];
  if (item === undefined) {
    return findFirstSequential(items, probe, index + 1);
  }
  const result = await probe(item);
  if (result !== undefined) {
    return result;
  }
  return findFirstSequential(items, probe, index + 1);
}

/**
 * Transform `items` strictly sequentially via `mapper`, preserving input order
 * and fail-fast error semantics.
 */
export async function mapSequential<T, R>(
  items: readonly T[],
  mapper: (item: T, index: number) => Promise<R>,
  index = 0,
  acc: R[] = [],
): Promise<R[]> {
  if (index >= items.length) {
    return acc;
  }
  const item = items[index];
  if (item === undefined) {
    return mapSequential(items, mapper, index + 1, acc);
  }
  acc.push(await mapper(item, index));
  return mapSequential(items, mapper, index + 1, acc);
}
