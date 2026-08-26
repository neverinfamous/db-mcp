import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Command } from "commander";
import { getEnvironmentState, outputJson, handleCliError } from "../utils.js";
import { ZodError, type ZodIssue } from "zod";
import { ExitCode } from "../constants.js";
import { logger } from "../../utils/logger/index.js";

describe("CLI Utils", () => {
  describe("getEnvironmentState", () => {
    let originalEnv: NodeJS.ProcessEnv;
    let command: Command;

    beforeEach(() => {
      originalEnv = process.env;
      process.env = { ...originalEnv };
      delete process.env.CI;
      delete process.env.NONINTERACTIVE;
      command = new Command();
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it("should detect JSON mode from command options", () => {
      command.option("--json");
      command.parse(["node", "test", "--json"]);
      
      const state = getEnvironmentState(command);
      expect(state.isJson).toBe(true);
      expect(state.isInteractive).toBe(false); // JSON mode forces non-interactive
    });

    it("should detect JSON mode from local options", () => {
      const state = getEnvironmentState(command, { json: true });
      expect(state.isJson).toBe(true);
    });

    it("should detect CI environments", () => {
      process.env.CI = "true";
      const state = getEnvironmentState(command);
      expect(state.isCi).toBe(true);
      expect(state.isInteractive).toBe(false);
    });

    it("should detect NONINTERACTIVE environments", () => {
      process.env.NONINTERACTIVE = "1";
      const state = getEnvironmentState(command);
      expect(state.isCi).toBe(true);
      expect(state.isNonInteractive).toBe(true);
    });

    it("should force non-interactive when local 'yes' is provided", () => {
      // Even if TTY and not CI
      const state = getEnvironmentState(command, { yes: true });
      expect(state.isInteractive).toBe(false);
      expect(state.isNonInteractive).toBe(true);
    });
  });

  describe("outputJson", () => {
    it("should write properly formatted JSON to stdout", () => {
      const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      
      outputJson({ success: true, count: 42 });
      
      expect(writeSpy).toHaveBeenCalledWith('{\n  "success": true,\n  "count": 42\n}\n');
      writeSpy.mockRestore();
    });
  });

  describe("handleCliError", () => {
    let writeSpy: any;
    let errorSpy: any;
    let consoleErrorSpy: any;
    let exitSpy: any;

    beforeEach(() => {
      writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
      consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as any);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should format standard Errors", () => {
      const err = new Error("Test error");
      handleCliError(err, false);
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleErrorSpy.mock.calls[0][0]).toContain("Error: Test error");
      expect(exitSpy).toHaveBeenCalledWith(ExitCode.ERROR);
    });

    it("should format ZodErrors", () => {
      const zodIssue: ZodIssue = {
        code: "invalid_type",
        expected: "string",
        received: "undefined",
        path: ["database", "path"],
        message: "Required",
      };
      const error = new ZodError([zodIssue]);
      
      handleCliError(error, false, ExitCode.VALIDATION);
      
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleErrorSpy.mock.calls[0][0]).toContain("Error: Invalid configuration at 'database.path': Required");
      expect(exitSpy).toHaveBeenCalledWith(ExitCode.VALIDATION);
    });

    it("should output JSON when isJson is true", () => {
      handleCliError(new Error("JSON error"), true);
      
      expect(errorSpy).not.toHaveBeenCalled();
      expect(writeSpy).toHaveBeenCalled();
      const output = JSON.parse(writeSpy.mock.calls[0][0]);
      expect(output).toEqual({
        valid: false,
        errors: ["JSON error"]
      });
      expect(exitSpy).toHaveBeenCalledWith(ExitCode.ERROR);
    });
  });
});
