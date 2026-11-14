export function getTextTrimCaseSubstringConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "trim" ||
    scopedKey === "text.trim" ||
    methodName === "textTrim" ||
    scopedKey === "text.textTrim"
  )
    return new Set([
      "tableName",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(result["mode"] !== undefined
        ? []
        : ["mode", "side", "direction", "trimMode", "type"].filter((k) => {
            const v: unknown = arg[k as keyof typeof arg];
            if (typeof v !== "string") {
              return argKeys.length > 1;
            }
            const cleaned = v
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
              .replace(/[\s-]+/g, "_");
            return (
              /^(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim_start|trimstart|trim_end|trimend|trim_left|trimleft|trim_right|trimright|all|sides)$/.test(
                cleaned,
              ) || argKeys.length > 1
            );
          })),
      ...(result["characters"] !== undefined
        ? []
        : ["characters", "chars", "char", "trimChars"]),
    ]);
  if (
    methodName === "case" ||
    scopedKey === "text.case" ||
    methodName === "textCase" ||
    scopedKey === "text.textCase" ||
    methodName === "upper" ||
    scopedKey === "text.upper" ||
    methodName === "uppercase" ||
    scopedKey === "text.uppercase" ||
    methodName === "toUpperCase" ||
    scopedKey === "text.toUpperCase" ||
    methodName === "lower" ||
    scopedKey === "text.lower" ||
    methodName === "lowercase" ||
    scopedKey === "text.lowercase" ||
    methodName === "toLowerCase" ||
    scopedKey === "text.toLowerCase"
  )
    return new Set([
      "tableName",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(result["mode"] === undefined &&
      methodName !== "upper" &&
      scopedKey !== "text.upper" &&
      methodName !== "uppercase" &&
      scopedKey !== "text.uppercase" &&
      methodName !== "toUpperCase" &&
      scopedKey !== "text.toUpperCase" &&
      methodName !== "lower" &&
      scopedKey !== "text.lower" &&
      methodName !== "lowercase" &&
      scopedKey !== "text.lowercase" &&
      methodName !== "toLowerCase" &&
      scopedKey !== "text.toLowerCase"
        ? [
            "mode",
            "caseMode",
            "case",
            "type",
            "operation",
            "action",
            "format",
            "to",
            "direction",
          ]
        : []),
    ]);
  if (
    methodName === "substring" ||
    scopedKey === "text.substring" ||
    methodName === "textSubstring" ||
    scopedKey === "text.textSubstring" ||
    methodName === "substr" ||
    scopedKey === "text.substr" ||
    methodName === "textSubstr" ||
    scopedKey === "text.textSubstr"
  )
    return new Set([
      "tableName",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(result["start"] === undefined
        ? ["start", "startIndex", "startPos", "from", "index", "position", "pos"]
        : []),
      ...(result["length"] === undefined
        ? [
            "length",
            "len",
            "count",
            "numChars",
            ...(typeof Reflect.get(arg, "size") === "number" ||
            typeof Reflect.get(arg, "size") === "bigint" ||
            (typeof Reflect.get(arg, "size") === "string" &&
              /^\s*-?\d+\s*$/.test(String(Reflect.get(arg, "size"))))
              ? ["size"]
              : []),
          ]
        : []),
    ]);
  return undefined;
}

export function getTextNormalizeValidateConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    (methodName === "normalize" ||
      methodName === "textNormalize" ||
      scopedKey === "text.normalize" ||
      scopedKey === "text.textNormalize") &&
    groupName !== "vector" &&
    groupName !== "json" &&
    scopedKey !== "vector.normalize" &&
    scopedKey !== "json.normalize"
  )
    return new Set([
      ...(["tableName", "tbl"].filter(
        () => argKeys.length > 1 || Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      "normalization",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...([
        "mode",
        "form",
        ...(result["mode"] === undefined
          ? ["type", "operation", "action", "format"]
          : []),
      ].filter((k) => {
        if (result["mode"] === undefined) {
          return true;
        }
        const v: unknown = Reflect.get(arg, k);
        return (
          typeof v === "string" &&
          /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i.test(
            v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
          )
        );
      })),
    ]);
  if (
    (methodName === "validate" ||
      methodName === "textValidate" ||
      scopedKey === "text.validate" ||
      scopedKey === "text.textValidate") &&
    groupName !== "json" &&
    scopedKey !== "json.validate"
  )
    return new Set([
      ...(["tableName", "tbl"].filter(
        () => argKeys.length > 1 || Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      "maxInvalid",
      "maxInvalidRows",
      "maxErrors",
      "customPattern",
      "regex",
      "regexp",
      "customRegex",
      "expr",
      "expression",
      "customFlags",
      "regexFlags",
      "validationType",
      "validator",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(["flags"].filter((k) => {
        if (
          result["pattern"] === "custom" ||
          "customPattern" in arg ||
          "custom_pattern" in arg ||
          "regex" in arg ||
          "regexp" in arg ||
          "customRegex" in arg ||
          "custom_regex" in arg ||
          "expr" in arg ||
          "expression" in arg
        ) {
          return true;
        }
        const v: unknown = Reflect.get(arg, k);
        return typeof v === "string" && /^[gimsuy]*$/.test(v.trim());
      })),
      ...([
        "pattern",
        ...(result["pattern"] === undefined
          ? ["type", "format", "mode", "rule"]
          : []),
      ].filter((k) => {
        if (result["pattern"] === undefined) {
          return true;
        }
        const v: unknown = Reflect.get(arg, k);
        return (
          v instanceof RegExp ||
          Object.prototype.toString.call(v) === "[object RegExp]" ||
          (typeof v === "string" &&
            /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i.test(
              v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
            ))
        );
      })),
    ]);
  return undefined;
}

export function getTextSplitConcatConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "split" ||
    scopedKey === "text.split" ||
    methodName === "textSplit" ||
    scopedKey === "text.textSplit"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "tableName",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      "maxSplits",
      "maxParts",
      "trim",
      "trimParts",
      ...(result["column"] === undefined
        ? ["column", "columnName", "col", "field"]
        : []),
      ...(result["delimiter"] === undefined
        ? ["delimiter", "delim", "sep", "separator", "splitBy"]
        : []),
    ]);
  if (
    methodName === "concat" ||
    scopedKey === "text.concat" ||
    methodName === "textConcat" ||
    scopedKey === "text.textConcat"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      "tableName",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["columns"] === undefined
        ? [
            "columns",
            "columnNames",
            "cols",
            "fields",
            "column",
            "columnName",
            "col",
            "field",
          ]
        : []),
      ...(result["separator"] === undefined
        ? ["separator", "sep", "delim", "delimiter"]
        : []),
    ]);
  return undefined;
}
