const isBlankOrQuotedBlank = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";

const preserveConflictingSnakeCaseKeys = (
  arg: Record<string, unknown>,
  canonicalKey: string,
  canonicalValue: unknown,
  normalized: Record<string, unknown>,
): void => {
  for (const [rawK, rawV] of Object.entries(arg)) {
    const rawCamel = rawK.replace(/_([a-z])/g, (_, l: string) =>
      l.toUpperCase(),
    );
    if (
      rawK !== canonicalKey &&
      rawCamel === canonicalKey &&
      rawV !== null &&
      rawV !== undefined &&
      !isBlankOrQuotedBlank(rawV) &&
      !Object.is(rawV, canonicalValue)
    ) {
      Object.defineProperty(normalized, rawK, {
        value: rawV,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
};

export const normalizeVacuumDumpObjectArg = (
  arg: Record<string, unknown>,
): Record<string, unknown> => {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(arg)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    const existing = Object.hasOwn(normalized, camelKey)
      ? normalized[camelKey]
      : undefined;
    const existingIsBlank = isBlankOrQuotedBlank(existing);
    const valueIsBlank = isBlankOrQuotedBlank(value);
    const shouldAssign =
      existing === undefined ||
      ((existing === null || existingIsBlank) &&
        value !== null &&
        value !== undefined &&
        !valueIsBlank) ||
      (key === camelKey &&
        value !== null &&
        value !== undefined &&
        (!valueIsBlank || existing === null || existingIsBlank));
    if (shouldAssign) {
      if (
        key === camelKey &&
        existing !== undefined &&
        existing !== null &&
        !existingIsBlank &&
        !valueIsBlank
      ) {
        preserveConflictingSnakeCaseKeys(arg, key, value, normalized);
      }
      Object.defineProperty(normalized, camelKey, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else if (
      key !== camelKey &&
      existing !== null &&
      !existingIsBlank &&
      value !== null &&
      value !== undefined &&
      !valueIsBlank &&
      !Object.is(existing, value)
    ) {
      Object.defineProperty(normalized, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return normalized;
};
