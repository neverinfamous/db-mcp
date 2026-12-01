/**
 * SQLCipher encryption key helpers for pragma construction and error redaction.
 */

const RAW_HEX_KEY_PATTERN = /^[xX]'([0-9a-fA-F]{64})'$/;

/**
 * Extract the 64-character hex payload when an encryption key uses SQLCipher's
 * raw-key literal format (`x'<64-hex>'` or `X'<64-hex>'`). Returns `undefined`
 * for standard passphrase keys.
 */
export function extractRawHexKey(encryptionKey: string): string | undefined {
  const match = RAW_HEX_KEY_PATTERN.exec(encryptionKey);
  return match?.[1];
}

/**
 * Build the SQLCipher PRAGMA assignment string (`hexkey` for raw 256-bit
 * `x'<64-hex>'` keys, quoted `key` for passphrases).
 */
export function buildSqlCipherKeyPragma(
  encryptionKey: string,
  quoteStyle: "single" | "double" = "single",
): string {
  const rawHex = extractRawHexKey(encryptionKey);
  if (rawHex !== undefined) {
    return `hexkey = '${rawHex}'`;
  }
  if (quoteStyle === "double") {
    const escaped = encryptionKey.replaceAll('"', '""');
    return `key = "${escaped}"`;
  }
  const escaped = encryptionKey.replaceAll("'", "''");
  return `key = '${escaped}'`;
}

/**
 * Redact an encryption key (including quote-escaped variants and extracted raw
 * hex payload) from an error message before logging or rethrowing.
 */
export function redactEncryptionKeyInMessage(
  message: string,
  encryptionKey: string | undefined,
): string {
  if (encryptionKey === undefined || encryptionKey === "") {
    return message;
  }
  const rawHex = extractRawHexKey(encryptionKey);
  const singleEscaped = encryptionKey.replaceAll("'", "''");
  const doubleEscaped = encryptionKey.replaceAll('"', '""');
  let sanitized = message;
  if (doubleEscaped !== encryptionKey) {
    sanitized = sanitized.replaceAll(doubleEscaped, "[REDACTED]");
  }
  if (singleEscaped !== encryptionKey) {
    sanitized = sanitized.replaceAll(singleEscaped, "[REDACTED]");
  }
  sanitized = sanitized.replaceAll(encryptionKey, "[REDACTED]");
  if (rawHex !== undefined) {
    sanitized = sanitized.replaceAll(rawHex, "[REDACTED]");
  }
  return sanitized;
}
