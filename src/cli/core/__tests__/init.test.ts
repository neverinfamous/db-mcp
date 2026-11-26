import { describe, it, expect, vi } from "vitest";
import { generateInitConfig, checkConfigExists, writeInitConfig } from "../init.js";
import type { McpServerConfig } from "../../../types/index.js";

describe("init command core logic", () => {
  describe("generateInitConfig", () => {
    it("should generate default stdio config with memory db when no args provided", () => {
      const config = generateInitConfig();
      expect(config.transport).toBe("stdio");
      expect(config.databases).toHaveLength(1);
      expect(config.databases?.[0].type).toBe("sqlite");
      expect(config.databases?.[0].connectionString).toBe(":memory:");
    });

    it("should generate http config with specific port", () => {
      const config = generateInitConfig({ transport: "http", port: 8080 });
      expect(config.transport).toBe("http");
      expect(config.port).toBe(8080);
      expect(config.databases).toHaveLength(1); // falls back to memory db if no db specified
    });

    it("should generate config with specific native database", () => {
      const config = generateInitConfig({ transport: "http", port: 4000, databases: [{ type: "native", path: "./mydb.sqlite" }] });
      expect(config.transport).toBe("http");
      expect(config.port).toBe(4000);
      expect(config.databases).toHaveLength(1);
      expect(config.databases?.[0].connectionString).toBe("./mydb.sqlite");
      expect(config.databases?.[0].options?.backend).toBe("better-sqlite3");
    });

    it("should generate config with multiple databases", () => {
      const config = generateInitConfig({
        databases: [
          { type: "native", path: "./db1.sqlite" },
          { type: "wasm", path: "./db2.sqlite" }
        ]
      });
      expect(config.databases).toHaveLength(2);
      expect(config.databases?.[0].connectionString).toBe("./db1.sqlite");
      expect(config.databases?.[0].options?.backend).toBe("better-sqlite3");
      expect(config.databases?.[1].connectionString).toBe("./db2.sqlite");
      expect(config.databases?.[1].options?.backend).toBeUndefined();
    });
  });

  describe("checkConfigExists", () => {
    it("should return true if file exists", async () => {
      const mockFs = { access: vi.fn().mockResolvedValue(undefined) };
      const exists = await checkConfigExists("/path/to/config.json", mockFs as any);
      expect(exists).toBe(true);
      expect(mockFs.access).toHaveBeenCalledWith("/path/to/config.json");
    });

    it("should return false if file does not exist", async () => {
      const mockFs = { access: vi.fn().mockRejectedValue(new Error("ENOENT")) };
      const exists = await checkConfigExists("/path/to/config.json", mockFs as any);
      expect(exists).toBe(false);
    });
  });

  describe("writeInitConfig", () => {
    it("should write config file", async () => {
      const mockFs = { writeFile: vi.fn().mockResolvedValue(undefined) };
      const config: Partial<McpServerConfig> = { transport: "stdio" };
      await writeInitConfig(config, "/path/to/config.json", mockFs as any);
      expect(mockFs.writeFile).toHaveBeenCalledWith(
        "/path/to/config.json",
        JSON.stringify(config, null, 2),
        { encoding: "utf-8", mode: 0o600 }
      );
    });
  });
});
