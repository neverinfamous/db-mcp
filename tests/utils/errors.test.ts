/**
 * Error System Tests
 *
 * Tests for the enhanced error system including:
 * - Error class instantiation and properties
 * - Pattern-based suggestion matching
 * - Error categorization
 * - formatHandlerError and wrapError utilities
 * - Error response structure
 *
 * Phase 2 of db-mcp Security Test Coverage Improvement Plan
 */

import { describe, it, expect } from "vitest";
import {
  DbMcpError,
  ValidationError,
  ConnectionError,
  QueryError,
  PermissionError,
  ResourceNotFoundError,
  ConfigurationError,
  InternalError,
  ExtensionNotAvailableError,
  ErrorCategory,
  formatHandlerError,
  wrapError,
  isDbMcpError,
  suggestTableName,
} from "../../src/utils/errors/index.js";
import { sanitizeErrorMessage } from "../../src/utils/errors/format.js";
import { redactString } from "../../src/utils/redaction.js";
import {
  validateAggregateFunction,
  validateSafeExpression,
} from "../../src/utils/validate-json-path.js";

// =============================================================================
// Base DbMcpError Tests
// =============================================================================

describe("DbMcpError", () => {
  it("should create error with basic properties", () => {
    const error = new DbMcpError(
      "Test error",
      "TEST_CODE",
      ErrorCategory.VALIDATION,
    );

    expect(error.message).toBe("Test error");
    expect(error.code).toBe("TEST_CODE");
    expect(error.category).toBe(ErrorCategory.VALIDATION);
    expect(error.name).toBe("DbMcpError");
    expect(error.recoverable).toBe(false);
  });

  it("should support suggestions", () => {
    const error = new DbMcpError("Test", "CODE", ErrorCategory.QUERY, {
      suggestion: "Try this instead",
    });

    expect(error.suggestion).toBe("Try this instead");
  });

  it("should support details", () => {
    const error = new DbMcpError("Test", "CODE", ErrorCategory.QUERY, {
      details: { table: "users", column: "id" },
    });

    expect(error.details).toEqual({ table: "users", column: "id" });
  });

  it("should support cause chain", () => {
    const cause = new Error("Original error");
    const error = new DbMcpError("Wrapped", "CODE", ErrorCategory.INTERNAL, {
      cause,
    });

    expect(error.cause).toBe(cause);
  });

  it("should support recoverable flag", () => {
    const error = new DbMcpError("Test", "CODE", ErrorCategory.CONNECTION, {
      recoverable: true,
    });

    expect(error.recoverable).toBe(true);
  });

  describe("toResponse", () => {
    it("should convert to structured response", () => {
      const error = new DbMcpError("Test error", "TEST", ErrorCategory.QUERY, {
        suggestion: "Fix it",
        details: { sql: "SELECT *" },
      });

      const response = error.toResponse();

      expect(response).toEqual({
        success: false,
        error: "Test error",
        code: "TEST",
        category: ErrorCategory.QUERY,
        suggestion: "Fix it",
        recoverable: false,
        details: { sql: "SELECT *" },
      });
    });
  });
});

// =============================================================================
// Specific Error Class Tests
// =============================================================================

describe("ValidationError", () => {
  it("should have correct category", () => {
    const error = new ValidationError("Invalid input");

    expect(error.category).toBe(ErrorCategory.VALIDATION);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.recoverable).toBe(false);
  });

  it("should accept custom code", () => {
    const error = new ValidationError("Bad table", "INVALID_TABLE");

    expect(error.code).toBe("INVALID_TABLE");
  });
});

describe("ConnectionError", () => {
  it("should have correct category and be recoverable", () => {
    const error = new ConnectionError("Connection failed");

    expect(error.category).toBe(ErrorCategory.CONNECTION);
    expect(error.code).toBe("CONNECTION_ERROR");
    expect(error.recoverable).toBe(true); // Connection errors are transient
  });
});

describe("QueryError", () => {
  it("should have correct category", () => {
    const error = new QueryError("Syntax error");

    expect(error.category).toBe(ErrorCategory.QUERY);
    expect(error.code).toBe("QUERY_ERROR");
  });

  it("should include SQL in details", () => {
    const error = new QueryError("Syntax error", "DB_QUERY_FAILED", {
      sql: "SELECT * FORM users",
    });

    expect(error.details).toHaveProperty("sql", "SELECT * FORM users");
  });
});

describe("PermissionError", () => {
  it("should have correct category", () => {
    const error = new PermissionError("Access denied");

    expect(error.category).toBe(ErrorCategory.PERMISSION);
    expect(error.code).toBe("PERMISSION_ERROR");
  });
});

describe("ResourceNotFoundError", () => {
  it("should have correct category", () => {
    const error = new ResourceNotFoundError("Table not found");

    expect(error.category).toBe(ErrorCategory.RESOURCE);
    expect(error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("should include resource info in details", () => {
    const error = new ResourceNotFoundError("Not found", "TABLE_NOT_FOUND", {
      resourceType: "table",
      resourceName: "users",
    });

    expect(error.details).toHaveProperty("resourceType", "table");
    expect(error.details).toHaveProperty("resourceName", "users");
  });
});

describe("ConfigurationError", () => {
  it("should have correct category", () => {
    const error = new ConfigurationError("Missing config");

    expect(error.category).toBe(ErrorCategory.CONFIGURATION);
    expect(error.code).toBe("CONFIG_ERROR");
  });
});

describe("InternalError", () => {
  it("should have correct category", () => {
    const error = new InternalError("Unexpected failure");

    expect(error.category).toBe(ErrorCategory.INTERNAL);
    expect(error.code).toBe("INTERNAL_ERROR");
  });
});

// =============================================================================
// Pattern-Based Suggestion Tests
// =============================================================================

describe("Pattern-based suggestions", () => {
  it("should suggest fix for invalid table name", () => {
    const error = new DbMcpError(
      "Invalid table name: 123users",
      "CODE",
      ErrorCategory.VALIDATION,
    );

    expect(error.suggestion).toContain("Table names must be non-empty");
  });

  it("should map virtual-table shadow drop failures to SHADOW_TABLE_PROTECTED", () => {
    const error = new DbMcpError(
      "Write query failed: table docs_fts_data may not be dropped",
      "DB_QUERY_FAILED",
      ErrorCategory.QUERY,
    );

    expect(error.code).toBe("SHADOW_TABLE_PROTECTED");
    expect(error.suggestion).toContain("Drop the parent virtual table");
  });

  it("should suggest close table names for insertion/deletion typos (Levenshtein)", () => {
    const tables = ["test_users", "test_orders", "test_products"];
    expect(suggestTableName("test_prodcts", tables)).toContain(
      "Did you mean 'test_products'?",
    );
    expect(suggestTableName("tset_users", tables)).toContain(
      "Did you mean 'test_users'?",
    );
    expect(suggestTableName("completely_unrelated", tables)).toBe(
      "Table not found. Run sqlite_list_tables to see available tables.",
    );
  });

  it("should suggest fix for table not found", () => {
    const error = new DbMcpError(
      "no such table: users",
      "CODE",
      ErrorCategory.RESOURCE,
    );

    expect(error.suggestion).toContain("sqlite_list_tables");
  });

  it("should suggest fix for column not found", () => {
    const error = new DbMcpError(
      "no such column: email",
      "CODE",
      ErrorCategory.RESOURCE,
    );

    expect(error.suggestion).toContain("sqlite_describe_table");
  });

  it("should suggest fix for syntax error", () => {
    const error = new DbMcpError(
      "syntax error near FROM",
      "CODE",
      ErrorCategory.QUERY,
    );

    expect(error.suggestion).toContain("syntax");
  });

  it("should suggest fix for database is locked", () => {
    const error = new DbMcpError(
      "database is locked",
      "CODE",
      ErrorCategory.CONNECTION,
    );

    expect(error.suggestion).toContain("wait before retrying");
  });

  it("should map unknown database errors with embedded quotes or apostrophes to DATABASE_NOT_FOUND", () => {
    for (const msg of [
      'unknown database "missing_db"',
      'unknown database "a""b"',
      "unknown database \"a'b\"",
      "no such database: 'x''y'",
    ]) {
      const error = new DbMcpError(msg, "DB_QUERY_FAILED", ErrorCategory.QUERY);
      expect(error.code).toBe("DATABASE_NOT_FOUND");
      expect(error.category).toBe(ErrorCategory.RESOURCE);
      expect(error.suggestion).toContain("Database alias not found");
    }
  });
});

// =============================================================================
// Utility Function Tests
// =============================================================================

describe("formatHandlerError", () => {
  it("should format DbMcpError", () => {
    const error = new ValidationError("Invalid input", "INVALID", {
      suggestion: "Fix it",
    });

    const response = formatHandlerError(error);

    expect(response.success).toBe(false);
    expect(response.error).toBe("Invalid input");
    expect(response.code).toBe("INVALID");
    expect(response.category).toBe(ErrorCategory.VALIDATION);
    expect(response.suggestion).toBe("Fix it");
  });

  it("should format standard Error", () => {
    const error = new Error("Something went wrong");

    const response = formatHandlerError(error);

    expect(response.success).toBe(false);
    expect(response.error).toBe("Something went wrong");
    expect(response.code).toBe("UNKNOWN_ERROR");
  });

  it("should format non-Error values", () => {
    const response = formatHandlerError("string error");

    expect(response.success).toBe(false);
    expect(response.error).toBe("string error");
    expect(response.code).toBe("UNKNOWN_ERROR");
    expect(response.category).toBe(ErrorCategory.INTERNAL);
  });

  it("should apply pattern suggestions to standard errors", () => {
    const error = new Error("no such table: users");

    const response = formatHandlerError(error);

    expect(response.suggestion).toContain("sqlite_list_tables");
  });
});

describe("wrapError", () => {
  it("should return DbMcpError unchanged", () => {
    const original = new ValidationError("Already wrapped");

    const wrapped = wrapError(original);

    expect(wrapped).toBe(original);
  });

  it("should wrap standard Error", () => {
    const original = new Error("Standard error");

    const wrapped = wrapError(original, "WRAPPED_ERROR", ErrorCategory.QUERY);

    expect(wrapped).toBeInstanceOf(DbMcpError);
    expect(wrapped.message).toBe("Standard error");
    expect(wrapped.code).toBe("WRAPPED_ERROR");
    expect(wrapped.cause).toBe(original);
  });

  it("should wrap string errors", () => {
    const wrapped = wrapError("String message");

    expect(wrapped).toBeInstanceOf(DbMcpError);
    expect(wrapped.message).toBe("String message");
  });

  it("should apply pattern-based category", () => {
    const error = new Error("no such table: users");

    const wrapped = wrapError(error);

    // Pattern should detect RESOURCE category
    expect(wrapped.suggestion).toContain("sqlite_list_tables");
  });
});

describe("isDbMcpError", () => {
  it("should return true for DbMcpError", () => {
    const error = new DbMcpError("Test", "CODE", ErrorCategory.INTERNAL);

    expect(isDbMcpError(error)).toBe(true);
  });

  it("should return true for subclasses", () => {
    expect(isDbMcpError(new ValidationError("Test"))).toBe(true);
    expect(isDbMcpError(new ConnectionError("Test"))).toBe(true);
    expect(isDbMcpError(new QueryError("Test"))).toBe(true);
    expect(isDbMcpError(new ExtensionNotAvailableError("csv"))).toBe(true);
  });

  it("should return false for standard Error", () => {
    expect(isDbMcpError(new Error("Test"))).toBe(false);
  });

  it("should return false for non-errors", () => {
    expect(isDbMcpError("string")).toBe(false);
    expect(isDbMcpError(null)).toBe(false);
    expect(isDbMcpError(undefined)).toBe(false);
    expect(isDbMcpError({})).toBe(false);
  });
});

// =============================================================================
// ExtensionNotAvailableError Tests
// =============================================================================

describe("ExtensionNotAvailableError", () => {
  it("should create with extension name", () => {
    const error = new ExtensionNotAvailableError("SpatiaLite");

    expect(error).toBeInstanceOf(DbMcpError);
    expect(error).toBeInstanceOf(ExtensionNotAvailableError);
    expect(error.message).toBe(
      "Extension 'SpatiaLite' is not installed or available",
    );
    expect(error.code).toBe("EXTENSION_MISSING");
    expect(error.category).toBe(ErrorCategory.CONFIGURATION);
    expect(error.name).toBe("ExtensionNotAvailableError");
    expect(error.details).toEqual({ extension: "SpatiaLite" });
    expect(error.recoverable).toBe(false);
  });

  it("should have default suggestion", () => {
    const error = new ExtensionNotAvailableError("csv");

    expect(error.suggestion).toContain("csv");
    expect(error.suggestion).toContain("environment variable");
  });

  it("should allow custom suggestion override", () => {
    const error = new ExtensionNotAvailableError("csv", {
      suggestion:
        "CSV extension not available in WASM mode. Use native SQLite.",
    });

    expect(error.suggestion).toBe(
      "CSV extension not available in WASM mode. Use native SQLite.",
    );
  });

  it("should merge extension name with additional details", () => {
    const error = new ExtensionNotAvailableError("SpatiaLite", {
      details: { wasmLimitation: true, platform: "wasm" },
    });

    expect(error.details).toEqual({
      extension: "SpatiaLite",
      wasmLimitation: true,
      platform: "wasm",
    });
  });

  it("should handle various extension names", () => {
    const extensions = ["SpatiaLite", "csv", "rtree", "FTS5", "xsv0"];

    for (const ext of extensions) {
      const error = new ExtensionNotAvailableError(ext);
      expect(error.message).toContain(ext);
      expect(error.details?.["extension"]).toBe(ext);
    }
  });

  it("should produce correct toResponse shape", () => {
    const error = new ExtensionNotAvailableError("csv");
    const response = error.toResponse();

    expect(response.success).toBe(false);
    expect(response.code).toBe("EXTENSION_MISSING");
    expect(response.category).toBe(ErrorCategory.CONFIGURATION);
    expect(response.recoverable).toBe(false);
    expect(response.details).toEqual({ extension: "csv" });
  });

  it("should work with formatHandlerError", () => {
    const error = new ExtensionNotAvailableError("rtree");
    const response = formatHandlerError(error);

    expect(response.success).toBe(false);
    expect(response.code).toBe("EXTENSION_MISSING");
    expect(response.category).toBe(ErrorCategory.CONFIGURATION);
  });
});

// =============================================================================
// ErrorCategory Tests
// =============================================================================

describe("ErrorCategory enum", () => {
  it("should have all expected categories", () => {
    expect(ErrorCategory.VALIDATION).toBeDefined();
    expect(ErrorCategory.CONNECTION).toBeDefined();
    expect(ErrorCategory.QUERY).toBeDefined();
    expect(ErrorCategory.PERMISSION).toBeDefined();
    expect(ErrorCategory.RESOURCE).toBeDefined();
    expect(ErrorCategory.CONFIGURATION).toBeDefined();
    expect(ErrorCategory.INTERNAL).toBeDefined();
  });
});

// =============================================================================
// Error Stack Trace Tests
// =============================================================================

describe("Error stack traces", () => {
  it("should capture stack trace", () => {
    const error = new ValidationError("Test error");

    expect(error.stack).toBeDefined();
    expect(error.stack).toContain("ValidationError");
  });
});

describe("Pass 7 redaction & safe expression hardening", () => {
  it("redacts Bearer/API tokens without path delimiters and redacts Windows filenames", () => {
    const bearer = sanitizeErrorMessage("Authorization failed Bearer secretTokenValue");
    expect(bearer).not.toContain("secretTokenValue");
    expect(bearer).toContain("<redacted_credential>");

    const ghp = sanitizeErrorMessage("bad token ghp_abcdefghij123456");
    expect(ghp).not.toContain("ghp_abcdefghij123456");

    const winPath = sanitizeErrorMessage("Failed to open C:\\Users\\alice\\secret.db");
    expect(winPath).not.toContain("alice");
    expect(winPath).not.toContain("secret.db");
    expect(winPath).toContain("<redacted_path>");

    const uncPath = sanitizeErrorMessage("Cannot access \\\\fileserver\\confidential\\prod.db");
    expect(uncPath).not.toContain("fileserver");
    expect(uncPath).not.toContain("prod.db");
    expect(uncPath).toContain("<redacted_path>");

    const unixPath = sanitizeErrorMessage("Cannot open /var/lib/sqlite/secret.db or '/etc/passwd'");
    expect(unixPath).not.toContain("secret.db");
    expect(unixPath).not.toContain("passwd");
    expect(unixPath).toContain("<redacted_path>");

    const shadowHint = sanitizeErrorMessage(
      "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Create indexes on regular base tables instead.",
    );
    expect(shadowHint).not.toContain("<redacted_path>");
    expect(shadowHint).toContain("'_data'/'_idx'/'_config'/'_docsize'");
    expect(shadowHint).toContain("'_node'/'_parent'/'_rowid').");

    const quotedSecret = sanitizeErrorMessage('Failed with password="my super secret passphrase"');
    expect(quotedSecret).not.toContain("secret");
    expect(quotedSecret).not.toContain("passphrase");

    const nestedErr = formatHandlerError(
      new ValidationError("bad input", "ERR", {
        details: { nested: { api_key: "topsecret123", msg: "C:\\tmp\\leak.db" } },
      }),
    );
    expect(nestedErr.details).toEqual({
      nested: { api_key: "<redacted_credential>", msg: "<redacted_path>" },
    });
  });

  it("blocks quoted SQLite function names, bracket-lexer escapes, and oversized aggregates while preserving quoted column keywords", () => {
    expect(() => validateSafeExpression('"randomblob"(1000000000)')).toThrow(ValidationError);
    expect(() => validateSafeExpression("`load_extension`('evil.so')")).toThrow(ValidationError);
    expect(() => validateSafeExpression("[writefile]('a', 'b')")).toThrow(ValidationError);
    expect(() =>
      validateSafeExpression("[a[b'] + (SELECT sql FROM sqlite_master LIMIT 1) -- '"),
    ).toThrow(ValidationError);
    expect(() => validateAggregateFunction(`COUNT(${"a".repeat(520)})`)).toThrow(ValidationError);
    expect(() => validateSafeExpression('"order" > 0')).not.toThrow();
  });

  it("redacts JSON-quoted credentials, Bearer header chains, and safely formats bigint/Uint8Array details", () => {
    const jsonErr = sanitizeErrorMessage(
      'Config failure {"password": "hunter2", "cipher_key": "0xdeadbeef"}',
    );
    expect(jsonErr).not.toContain("hunter2");
    expect(jsonErr).not.toContain("0xdeadbeef");

    const authBearer = sanitizeErrorMessage(
      "Header rejected: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secretPayload",
    );
    expect(authBearer).not.toContain("secretPayload");

    const tokenBearer = redactString("token: Bearer topSecretJwtValue123");
    expect(tokenBearer).not.toContain("topSecretJwtValue123");

    const sqliteCreds = sanitizeErrorMessage("sqlite://admin:topSecretDbPass@db.internal/prod.db");
    expect(sqliteCreds).not.toContain("topSecretDbPass");

    const multiSpaceBearer = redactString("Authorization: Bearer  twoSpaceSecret99");
    expect(multiSpaceBearer).not.toContain("twoSpaceSecret99");

    const npmExact30 = redactString(`npm_${"a".repeat(30)}`);
    expect(npmExact30).toBe("[REDACTED]");

    expect(redactString("authorization=secret123 credential=cred99 token=a")).not.toContain("secret123");
    expect(redactString("authorization=secret123 credential=cred99 token=a")).not.toContain("cred99");
    expect(redactString("token=a")).toBe("[REDACTED]");

    const formatted = formatHandlerError(
      new ValidationError("bad payload", "ERR", {
        details: {
          count: 42n,
          blob: new Uint8Array([1, 2, 3, 4]),
        },
      }),
    );
    expect(formatted.details).toEqual({
      count: "42",
      blob: "[Uint8Array(4 bytes)]",
    });
  });

  it("redacts DATABASE_URL, AZURE_*, and composite api_key/private_key pairs in sanitizeErrorMessage", () => {
    const dbUrlErr = sanitizeErrorMessage("DATABASE_URL=sqlite:///var/data/prod.db failed");
    expect(dbUrlErr).not.toContain("prod.db");
    expect(dbUrlErr).toContain("<redacted_credential>");

    const azureErr = sanitizeErrorMessage("Storage error AZURE_STORAGE_SAS=sv=2022-secret123");
    expect(azureErr).not.toContain("2022-secret123");
    expect(azureErr).toContain("<redacted_credential>");

    const apiKeyErr = sanitizeErrorMessage("auth failed api_key=topSecret999");
    expect(apiKeyErr).not.toContain("topSecret999");
    expect(apiKeyErr).toContain("api_key=<redacted_credential>");
  });
});
