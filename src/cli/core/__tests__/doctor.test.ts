import { describe, it, expect, vi } from "vitest";
import { DoctorOptionsSchema, analyzeSetup } from "../doctor.js";
import { ExitCode } from "../../constants.js";

describe("CLI Doctor Command Logic", () => {
  describe("DoctorOptionsSchema", () => {
    it("rejects blank --config values", () => {
      expect(() => DoctorOptionsSchema.parse({ config: "" })).toThrow();
      expect(() => DoctorOptionsSchema.parse({ config: "   " })).toThrow();
    });
  });

  describe("analyzeSetup", () => {
    it("should return a valid report when everything is configured properly", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({
        databases: [{ type: "sqlite", connectionString: "/valid.db" }]
      });
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi.fn().mockResolvedValue([]); // No errors
      
      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker
      );
      
      expect(report.valid).toBe(true);
      expect(report.exitCode).toBe(ExitCode.SUCCESS);
      expect(report.errors).toHaveLength(0);
    });

    it("should report missing databases as an error", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({});
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi.fn().mockResolvedValue([]);
      
      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker
      );
      
      expect(report.valid).toBe(false);
      expect(report.exitCode).toBe(ExitCode.VALIDATION);
      expect(report.errors).toContain("No databases configured.");
    });

    it("should report inaccessible databases as an error", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({
        databases: [{ type: "sqlite", connectionString: "/bad.db" }]
      });
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi.fn().mockResolvedValue(["Cannot access database at /bad.db"]);
      
      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker
      );
      
      expect(report.valid).toBe(false);
      expect(report.exitCode).toBe(ExitCode.NOT_FOUND);
      expect(report.errors).toContain("database: Cannot access database at /bad.db");
    });

    it("should catch and format schema validation errors", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({
        databases: [{ type: "sqlite", connectionString: "/db.db" }],
        transport: "invalid_transport_type", // Invalid enum
      });
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi.fn().mockResolvedValue([]);
      
      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker
      );
      
      expect(report.valid).toBe(false);
      expect(report.exitCode).toBe(ExitCode.VALIDATION);
      expect(report.errors.some(e => e.includes("schema:"))).toBe(true);
    });

    it("should redact secrets in configuration load and resolution errors", async () => {
      const mockFileResolver = vi.fn().mockImplementation(() => {
        throw new Error("Bad config with Bearer sk-doctor-secret-999 and DB_ENCRYPTION_KEY=supersecretkey");
      });
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi.fn().mockResolvedValue([]);

      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker
      );

      expect(report.valid).toBe(false);
      expect(report.errors.join("\n")).not.toContain("sk-doctor-secret-999");
      expect(report.errors.join("\n")).not.toContain("supersecretkey");
      expect(report.errors.join("\n")).toContain("[REDACTED]");
    });

    it("should redact secrets in database accessibility errors", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({
        databases: [{ type: "sqlite", connectionString: "file:///tmp/secret.db?key=my-db-secret" }],
      });
      const mockEnvResolver = vi.fn().mockReturnValue({});
      const mockDbChecker = vi
        .fn()
        .mockResolvedValue(["Cannot access database at file:///tmp/secret.db?key=my-db-secret&token=tok99"]);

      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker,
      );

      expect(report.valid).toBe(false);
      expect(report.exitCode).toBe(ExitCode.NOT_FOUND);
      expect(report.errors.join("\n")).not.toContain("my-db-secret");
      expect(report.errors.join("\n")).not.toContain("tok99");
      expect(report.errors.join("\n")).toContain("[REDACTED]");
    });

    it("should catch and redact envConfigResolver errors instead of rejecting", async () => {
      const mockFileResolver = vi.fn().mockReturnValue({
        databases: [{ type: "sqlite", connectionString: "/valid.db" }],
      });
      const mockEnvResolver = vi.fn().mockImplementation(() => {
        throw new Error("Invalid env ALLOWED_IO_ROOTS with Bearer sk-env-secret-123");
      });
      const mockDbChecker = vi.fn().mockResolvedValue([]);

      const report = await analyzeSetup(
        {},
        mockFileResolver,
        mockEnvResolver,
        mockDbChecker,
      );

      expect(report.valid).toBe(false);
      expect(report.exitCode).toBe(ExitCode.VALIDATION);
      expect(report.errors.join("\n")).toContain("Error loading environment configuration:");
      expect(report.errors.join("\n")).not.toContain("sk-env-secret-123");
      expect(report.errors.join("\n")).toContain("[REDACTED]");
    });
  });
});
