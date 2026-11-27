import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { createCli } from "../../index.js";

// Mock the process.exit to prevent tests from stopping
vi.spyOn(process, "exit").mockImplementation((code?: number) => {
  throw new Error(`process.exit called with ${code}`);
});

describe("Config Command Registration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  it("should register config dump and config validate commands", () => {
    const program = createCli();
    const configCmd = program.commands.find((c) => c.name() === "config");
    expect(configCmd).toBeDefined();
    
    if (configCmd) {
      const dumpCmd = configCmd.commands.find((c) => c.name() === "dump");
      const validateCmd = configCmd.commands.find((c) => c.name() === "validate");
      
      expect(dumpCmd).toBeDefined();
      expect(validateCmd).toBeDefined();
    }
  });
});
