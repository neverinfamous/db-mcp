const SENSITIVE_CONFIG_KEY_RE =
  /(?:token|secret|password|passwd|credential|(?:encryption|private|auth|api)_?key|jwks_?uri|database_?url)/i;

/**
 * Check whether a configuration key name holds sensitive material that must be redacted.
 */
export function isSensitiveConfigKey(key: string): boolean {
  return SENSITIVE_CONFIG_KEY_RE.test(key);
}
