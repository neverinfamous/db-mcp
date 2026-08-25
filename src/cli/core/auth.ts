import crypto from "node:crypto";

export function generateSecureToken(): string {
  return crypto.randomBytes(32).toString("hex");
}
