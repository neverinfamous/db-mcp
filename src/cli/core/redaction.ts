const SENSITIVE_CONFIG_KEY_RE =
  /(?:token|secret|password|passwd|encryptionkey|privatekey|apikey|api_key|jwksuri)/i;

/**
 * Check whether a configuration key name holds sensitive material that must be redacted.
 */
export function isSensitiveConfigKey(key: string): boolean {
  return SENSITIVE_CONFIG_KEY_RE.test(key);
}
