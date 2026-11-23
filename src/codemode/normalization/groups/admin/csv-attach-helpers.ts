import { isRecord } from "../../../../utils/type-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";

const stripOuterQuotesAndTrim = (val: string): string => {
  const t = val.trim();
  const q = t.slice(0, 1);
  if (
    t.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    t.endsWith(q) &&
    !t.slice(1, -1).includes(q)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

export const unwrapCsvArgs = (rawArgs: unknown[]): unknown[] => {
  let args = rawArgs.map((a): unknown => {
    if (
      a instanceof Set ||
      Object.prototype.toString.call(a) === "[object Set]"
    ) {
      const setArr = Array.from(a as Iterable<unknown>);
      return setArr.length === 1 ? setArr[0] : a;
    }
    if (Array.isArray(a) && a.length === 1) {
      return (a as unknown[])[0];
    }
    if (
      a instanceof Map ||
      Object.prototype.toString.call(a) === "[object Map]"
    ) {
      return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
    }
    return a;
  });
  if (args.some((a) => a !== undefined && a !== null)) {
    args = args.filter((a) => a !== undefined && a !== null);
  }
  if (
    args.length >= 2 &&
    isRecord(args[0]) &&
    !isRecord(args[args.length - 1])
  ) {
    args = [...args.slice(1), args[0]];
  }
  return args;
};

export const assertNoCsvPositionalOptionsConflict = (
  args: unknown[],
  effectiveParamMapping: readonly string[],
): void => {
  if (args.length < 2) return;
  const trailingOpts = args[args.length - 1];
  if (!isRecord(trailingOpts)) return;
  const posCount = Math.min(args.length - 1, effectiveParamMapping.length);
  for (let i = 0; i < posCount; i++) {
    const canonKey = effectiveParamMapping[i];
    const posVal = args[i];
    if (canonKey === undefined || posVal === undefined || posVal === null) {
      continue;
    }
    for (const [optKey, optVal] of Object.entries(trailingOpts)) {
      const camelOpt = optKey.replace(/_([a-z])/g, (_, l: string) =>
        l.toUpperCase(),
      );
      if (camelOpt !== canonKey || optVal === undefined || optVal === null) {
        continue;
      }
      if (Object.is(posVal, optVal)) continue;
      if (
        typeof posVal === "string" &&
        typeof optVal === "string" &&
        stripOuterQuotesAndTrim(posVal) === stripOuterQuotesAndTrim(optVal)
      ) {
        continue;
      }
      throw new ValidationError(
        `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
      );
    }
  }
};
