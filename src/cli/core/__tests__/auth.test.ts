import { describe, it, expect } from "vitest";
import { AuthStatusOptionsSchema, generateSecureToken } from "../auth.js";

describe("AuthStatusOptionsSchema", () => {
  it("rejects blank --config values", () => {
    expect(() => AuthStatusOptionsSchema.parse({ config: "" })).toThrow();
    expect(() => AuthStatusOptionsSchema.parse({ config: "   " })).toThrow();
  });

  it("accepts non-empty config paths", () => {
    expect(AuthStatusOptionsSchema.parse({ config: "./db-mcp.config.json" }).config).toBe("./db-mcp.config.json");
  });
});

describe("generateSecureToken", () => {
  it("should generate a 64-character hex string", () => {
    const token = generateSecureToken();
    expect(typeof token).toBe("string");
    expect(token.length).toBe(64); // 32 bytes = 64 hex characters
    expect(/^[a-f0-9]+$/i.test(token)).toBe(true);
  });

  it("should generate unique tokens", () => {
    const token1 = generateSecureToken();
    const token2 = generateSecureToken();
    expect(token1).not.toBe(token2);
  });
});
