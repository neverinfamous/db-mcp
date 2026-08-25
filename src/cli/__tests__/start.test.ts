import { describe, it, expect } from "vitest";
import { resolveServerConfig } from "../commands/start.js";

describe("CLI Start Command Logic", () => {
  describe("resolveServerConfig", () => {
    it("should merge default config with empty options", () => {
      const config = resolveServerConfig({}, {}, {});
      expect(config.databases).toEqual([]);
      // Default config should exist
      expect(config).toBeDefined();
    });

    it("should prioritize CLI options over env and file configs", () => {
      const rawOptions = { port: "8080" };
      const fileConfig = { port: 4000 };
      const envConfig = { port: 5000 };
      
      const config = resolveServerConfig(rawOptions, fileConfig, envConfig);
      expect(config.port).toBe(8080);
    });

    it("should map sqlite arguments to databases array", () => {
      const rawOptions = { sqlite: ["/data/db1.sqlite", "/data/db2.sqlite"] };
      
      const config = resolveServerConfig(rawOptions, {}, {});
      expect(config.databases).toBeDefined();
      expect(config.databases?.length).toBe(2);
      expect(config.databases?.[0].connectionString).toBe("/data/db1.sqlite");
      expect(config.databases?.[1].connectionString).toBe("/data/db2.sqlite");
    });

    it("should map sqliteNative arguments with extensions", () => {
      const rawOptions = { 
        sqliteNative: ["/data/db1.sqlite"],
        csv: true,
        spatialite: true,
        encryptionKey: "secret"
      };
      
      const config = resolveServerConfig(rawOptions, {}, {});
      expect(config.databases).toBeDefined();
      expect(config.databases?.length).toBe(1);
      
      const db = config.databases?.[0];
      expect(db?.type).toBe("sqlite");
      expect(db?.connectionString).toBe("/data/db1.sqlite");
      expect(db?.options?.backend).toBe("better-sqlite3");
      expect(db?.options?.csv).toBe(true);
      expect(db?.options?.spatialite).toBe(true);
      expect(db?.options?.encryptionKey).toBe("secret");
    });

    it("should throw a Zod error on invalid config", () => {
      const rawOptions = { port: "not_a_number" };
      // Depending on how Zod is configured, it may fail to parse options or config
      expect(() => resolveServerConfig(rawOptions, {}, {})).toThrow();
    });
  });
});
