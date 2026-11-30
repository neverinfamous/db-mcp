import { describe, it, expect } from "vitest";
import { validateMigrationSql } from "../../src/adapters/sqlite/tools/migration/helpers.js";
import { UNSAFE_FUNCTIONS } from "../../src/adapters/query-validation-constants.js";
import { ReadWriteLock } from "../../src/adapters/sqlite/read-write-lock.js";

describe("Audit Pass 2 Regressions", () => {
  it("validateMigrationSql blocks UNSAFE_FUNCTIONS and UNSAFE_PREFIX_PATTERN (quoted and unquoted) while allowing column 'edit'", () => {
    expect(() =>
      validateMigrationSql(
        "CREATE TABLE t(b BLOB); INSERT INTO t VALUES (zeroblob(1000000000));",
      ),
    ).toThrow(/unauthorized command or function call/i);

    expect(() =>
      validateMigrationSql(
        "CREATE TABLE t(b BLOB); INSERT INTO t VALUES (BlobFromFile('/etc/passwd'));",
      ),
    ).toThrow(/unauthorized command or function call/i);

    expect(() =>
      validateMigrationSql(
        `CREATE TABLE t(r INT); INSERT INTO t VALUES ("writefile"('/tmp/x', 'y'));`,
      ),
    ).toThrow(/unauthorized command or function call/i);

    expect(() =>
      validateMigrationSql(
        `CREATE TABLE t(r INT); INSERT INTO t VALUES ("writefile" /*cmt*/ ('/tmp/x', 'y'));`,
      ),
    ).toThrow(/unauthorized command or function call/i);

    expect(() => validateMigrationSql("SELECT SQLPROC_TEST();")).toThrow(
      /unauthorized command or function call/i,
    );

    expect(() =>
      validateMigrationSql('CREATE TABLE posts ("edit" INTEGER, title TEXT);'),
    ).not.toThrow();
  });

  it("validateMigrationSql allowlists CREATE VIRTUAL TABLE USING modules and blocks csv/xsv", () => {
    expect(() =>
      validateMigrationSql(
        "CREATE VIRTUAL TABLE leak USING csv(filename='/etc/passwd');",
      ),
    ).toThrow(/virtual table module 'csv' is not allowed/i);

    expect(() =>
      validateMigrationSql(
        'CREATE VIRTUAL TABLE IF NOT EXISTS main."leak" USING "xsv"(filename=\'/etc/passwd\');',
      ),
    ).toThrow(/virtual table module 'xsv' is not allowed/i);

    expect(() =>
      validateMigrationSql(
        "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body);",
      ),
    ).not.toThrow();

    expect(() =>
      validateMigrationSql(
        'CREATE TABLE safe_meta ("CREATE VIRTUAL TABLE" TEXT DEFAULT \'CREATE VIRTUAL TABLE x USING csv\');',
      ),
    ).not.toThrow();
  });

  it("includes XB_LOADXML and XB_STOREXML in UNSAFE_FUNCTIONS", () => {
    expect(UNSAFE_FUNCTIONS.has("XB_LOADXML")).toBe(true);
    expect(UNSAFE_FUNCTIONS.has("XB_STOREXML")).toBe(true);
  });

  it("ReadWriteLock ignores stale release closures from before dispose() + reset()", async () => {
    const lock = new ReadWriteLock();
    const staleWriteRelease = await lock.acquireWrite();

    lock.dispose();
    lock.reset();

    const newWriteRelease = await lock.acquireWrite();
    expect(lock.getStats().isWriting).toBe(true);

    // Stale pre-dispose release must NOT unlock the new epoch's active writer
    staleWriteRelease();
    expect(lock.getStats().isWriting).toBe(true);

    newWriteRelease();
    expect(lock.getStats().isWriting).toBe(false);
  });
});
