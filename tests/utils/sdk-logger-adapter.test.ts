import { describe, it, expect, vi, afterEach } from "vitest";
import { Logger, createSdkLoggerAdapter } from "../../src/utils/logger/index.js";

describe("createSdkLoggerAdapter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("routes debug and warn through Logger to stderr only with MCP_SDK_* codes", () => {
    const testLogger = new Logger();
    testLogger.setLevel("debug");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const adapter = createSdkLoggerAdapter("SERVER", testLogger);
    adapter.debug?.("session started", 42);
    adapter.warn?.("deprecated capability", { name: "legacy" });

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledTimes(2);

    const debugLine = String(errSpy.mock.calls[0]?.[0] ?? "");
    const warnLine = String(errSpy.mock.calls[1]?.[0] ?? "");
    expect(debugLine).toContain("[DEBUG] [SERVER] [MCP_SDK_DEBUG] session started 42");
    expect(warnLine).toContain('[WARNING] [SERVER] [MCP_SDK_WARN] deprecated capability {"name":"legacy"}');
  });

  it("short-circuits before formatting when log level is disabled", () => {
    const testLogger = new Logger();
    testLogger.setLevel("info");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const toStringSpy = vi.fn(() => "expensive");
    const lazyObj = {
      get secret(): string {
        toStringSpy();
        return "value";
      },
    };

    const adapter = createSdkLoggerAdapter("SERVER", testLogger);
    adapter.debug?.("ignored", lazyObj);

    expect(toStringSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("formats variadic args including Error, BigInt, circular objects, null, undefined, and empty objects", () => {
    const testLogger = new Logger();
    testLogger.setLevel("debug");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const circular: Record<string, unknown> = { a: 1n };
    circular["self"] = circular;
    const err = new TypeError("bad payload");

    const adapter = createSdkLoggerAdapter("TRANSPORT", testLogger);
    adapter.warn?.("failure", err, circular, 99n, null, undefined, {});

    expect(errSpy).toHaveBeenCalledTimes(1);
    const line = String(errSpy.mock.calls[0]?.[0] ?? "");
    expect(line).toContain("[WARNING] [TRANSPORT] [MCP_SDK_WARN]");
    expect(line).toContain("TypeError: bad payload");
    expect(line).toContain('"a":"1n"');
    expect(line).toContain('"self":"[Circular]"');
    expect(line).toContain("99n null undefined {}");
    expect(line).toContain('"errorName":"TypeError"');
  });

  it("skips empty or whitespace-only calls cleanly", () => {
    const testLogger = new Logger();
    testLogger.setLevel("debug");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const adapter = createSdkLoggerAdapter("SERVER", testLogger);
    adapter.debug?.();
    adapter.debug?.("   ", "\t\n");
    adapter.warn?.("");

    expect(errSpy).not.toHaveBeenCalled();
  });

  it("redacts sensitive object keys and token strings before writing to stderr", () => {
    const testLogger = new Logger();
    testLogger.setLevel("debug");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const adapter = createSdkLoggerAdapter("AUTH", testLogger);
    adapter.warn?.("oauth config", {
      client_secret: "super-secret-value",
      jwks_uri: "https://keycloak.internal/certs",
      password: "db-password-123",
      safe: "ok",
    });
    adapter.warn?.("header Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig");

    expect(errSpy).toHaveBeenCalledTimes(2);
    const firstLine = String(errSpy.mock.calls[0]?.[0] ?? "");
    const secondLine = String(errSpy.mock.calls[1]?.[0] ?? "");
    expect(firstLine).not.toContain("super-secret-value");
    expect(firstLine).not.toContain("keycloak.internal");
    expect(firstLine).not.toContain("db-password-123");
    expect(firstLine).toContain("[REDACTED]");
    expect(firstLine).toContain('"safe":"ok"');
    expect(secondLine).not.toContain("eyJhbGciOiJSUzI1NiJ9");
    expect(secondLine).toContain("[REDACTED]");
  });

  it("truncates oversized messages to 4096 characters", () => {
    const testLogger = new Logger();
    testLogger.setLevel("debug");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const adapter = createSdkLoggerAdapter("SERVER", testLogger);
    adapter.debug?.("x".repeat(6000));

    expect(errSpy).toHaveBeenCalledTimes(1);
    const line = String(errSpy.mock.calls[0]?.[0] ?? "");
    expect(line).toContain("... [TRUNCATED]");
    expect(line.length).toBeLessThan(4300);
  });
});
