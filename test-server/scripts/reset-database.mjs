import { existsSync, rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
    killDbMcpProcesses,
    verifyDatabase,
    createEncryptedCopy,
} from './lib/reset-database-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const testServerRoot = dirname(__dirname);
const projectRoot = dirname(testServerRoot);

// Colors for output
const esc = '\x1b';
const c = {
    cyan: `${esc}[36m`,
    white: `${esc}[37m`,
    green: `${esc}[32m`,
    gray: `${esc}[90m`,
    yellow: `${esc}[33m`,
    red: `${esc}[31m`,
    magenta: `${esc}[35m`,
    reset: `${esc}[0m`
};

const writeStep = (step, total, msg) => console.log(`\n${c.cyan}[${step}/${total}] ${c.white}${msg}${c.reset}`);
const writeSuccess = (msg) => console.log(`  ${c.green}[OK]${c.reset} ${msg}`);
const writeInfo = (msg) => console.log(`  ${c.gray}--> ${msg}${c.reset}`);
const writeWarn = (msg) => console.log(`  ${c.yellow}[!]${c.reset} ${msg}`);
const writeErr = (msg) => console.error(`  ${c.red}[X]${c.reset} ${msg}`);

// Parse arguments
const args = process.argv.slice(2);
let dbPath = '';
let skipVerify = false;
let verbose = false;

let endOfOptions = false;
for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!endOfOptions && arg === '--') {
        endOfOptions = true;
        continue;
    }
    if (!endOfOptions && (arg === '--db-path' || arg === '-d')) {
        const nextVal = args[++i];
        if (!nextVal || nextVal.trim() === '' || nextVal.startsWith('-')) {
            writeErr(`Missing or blank value for ${arg}`);
            process.exit(1);
        }
        dbPath = nextVal;
    } else if (!endOfOptions && (arg === '--skip-verify')) {
        skipVerify = true;
    } else if (!endOfOptions && (arg === '--verbose' || arg === '-v')) {
        verbose = true;
    } else {
        writeErr(`Unknown or unexpected argument: ${arg}. Supported flags: --db-path (-d), --skip-verify, --verbose (-v)`);
        process.exit(1);
    }
}

const defaultDbPath = resolve(projectRoot, 'data', 'test.db');
if (!dbPath) {
    dbPath = defaultDbPath;
}
const resolvedDbPath = resolve(dbPath);
const isDefaultDbPath =
    process.platform === 'win32'
        ? resolvedDbPath.toLowerCase() === defaultDbPath.toLowerCase()
        : resolvedDbPath === defaultDbPath;
const sqlFile = join(testServerRoot, 'test-database.sql');
const totalSteps = skipVerify ? 2 : 3;

console.log(`\n${c.magenta}========================================================${c.reset}`);
console.log(`${c.magenta}            DB-MCP Test Database Reset                   ${c.reset}`);
console.log(`${c.magenta}========================================================${c.reset}`);

if (!existsSync(sqlFile)) {
    writeErr(`test-database.sql not found at: ${sqlFile}`);
    process.exit(1);
}

console.log(`\n${c.gray}Script directory: ${__dirname}${c.reset}`);
console.log(`${c.gray}Database path: ${dbPath}${c.reset}`);
console.log(`${c.green}SQL seed file: ${sqlFile}${c.reset}`);

// ============================================================================
// Step 1: Clean up test artifacts and delete existing database
// ============================================================================
writeStep(1, totalSteps, 'Cleaning up test artifacts and deleting database...');

// Clean up backup/sidecar artifacts associated with target dbPath (never unrelated .db files)
const dbDir = dirname(dbPath);
const dbBaseName = basename(dbPath);
const dbStem = dbBaseName.replace(/\.db$/i, '');
const encryptedBaseName = /\.db$/i.test(dbBaseName)
    ? dbBaseName.replace(/\.db$/i, '-encrypted.db')
    : `${dbBaseName}-encrypted.db`;
const isAssociatedArtifact = (file) => {
    if (file === dbBaseName || file === encryptedBaseName) return false;
    if (
        file === `${dbBaseName}-wal` ||
        file === `${dbBaseName}-shm` ||
        file === `${dbBaseName}-journal` ||
        file === `${encryptedBaseName}-wal` ||
        file === `${encryptedBaseName}-shm` ||
        file === `${encryptedBaseName}-journal`
    ) {
        return false;
    }
    const isBackupExt =
        file.endsWith('.db') ||
        file.endsWith('.bak') ||
        file.endsWith('-wal') ||
        file.endsWith('-shm') ||
        file.endsWith('-journal');
    if (!isBackupExt) return false;
    return (
        file.startsWith(`${dbBaseName}.`) ||
        file.startsWith(`${dbStem}_backup`) ||
        file.startsWith(`${dbStem}-backup`) ||
        (isDefaultDbPath
            ? file.startsWith('backup_')
            : file.startsWith(`backup_${dbStem}`))
    );
};
if (existsSync(dbDir)) {
    try {
        const files = readdirSync(dbDir);
        let backupCount = 0;
        let killedForLock = false;
        for (const file of files) {
            if (!isAssociatedArtifact(file)) continue;
            const artifactPath = join(dbDir, file);
            try {
                rmSync(artifactPath, { force: true });
                if (verbose) writeInfo(`Deleted backup: ${file}`);
                backupCount++;
            } catch (rmErr) {
                const errCode = rmErr?.code;
                if (isDefaultDbPath && (errCode === 'EBUSY' || errCode === 'EPERM' || errCode === 'EACCES') && !killedForLock) {
                    writeWarn(`Could not delete ${file} (locked). Attempting to kill db-mcp processes...`);
                    killDbMcpProcesses(writeWarn);
                    killedForLock = true;
                    try {
                        rmSync(artifactPath, { force: true });
                        if (verbose) writeInfo(`Deleted backup: ${file}`);
                        backupCount++;
                        continue;
                    } catch (retryErr) {
                        writeWarn(`Failed to delete backup artifact ${file}: ${retryErr.message}`);
                        continue;
                    }
                }
                writeWarn(`Failed to delete backup artifact ${file}: ${rmErr.message}`);
            }
        }
        if (backupCount > 0) writeSuccess(`Cleaned up ${backupCount} backup file(s)`);
    } catch (e) {
        writeWarn(`Failed to clean backup files: ${e.message}`);
    }
}

// Clean up repo-global snapshots and SQL dumps only when resetting the default test.db
const snapshotDir = join(projectRoot, 'logs', 'snapshots');
if (isDefaultDbPath && existsSync(snapshotDir)) {
    try {
        const files = readdirSync(snapshotDir);
        let snapshotCount = 0;
        for (const file of files) {
            if (file.endsWith('.snapshot.json.gz')) {
                rmSync(join(snapshotDir, file), { force: true });
                if (verbose) writeInfo(`Deleted snapshot: ${file}`);
                snapshotCount++;
            }
        }
        if (snapshotCount > 0) writeSuccess(`Cleaned up ${snapshotCount} audit snapshot file(s)`);
    } catch (e) {
        writeWarn(`Failed to clean snapshots: ${e.message}`);
    }
}

if (isDefaultDbPath) {
    // Clean up dumps in test-server/
    try {
        const files = readdirSync(testServerRoot);
        let dumpCount = 0;
        for (const file of files) {
            if (file.endsWith('.sql') && file !== 'test-database.sql') {
                rmSync(join(testServerRoot, file), { force: true });
                if (verbose) writeInfo(`Deleted dump: ${file}`);
                dumpCount++;
            }
        }
        if (dumpCount > 0) writeSuccess(`Cleaned up ${dumpCount} dump file(s)`);
    } catch (e) {
        writeWarn(`Failed to clean dump files: ${e.message}`);
    }
}

// Delete main db files
const filesToDelete = [dbPath, `${dbPath}-shm`, `${dbPath}-wal`, `${dbPath}-journal`];
let deletedCount = 0;
let killedForLock = false;
for (const file of filesToDelete) {
    if (existsSync(file)) {
        try {
            rmSync(file, { force: true });
            deletedCount++;
            if (verbose) writeInfo(`Deleted: ${file}`);
        } catch (e) {
            if (isDefaultDbPath && !killedForLock) {
                writeWarn(`Could not delete ${file} (may be locked). Attempting to kill db-mcp processes...`);
                killDbMcpProcesses(writeWarn);
                killedForLock = true;
            }
            try {
                rmSync(file, { force: true });
                deletedCount++;
                if (verbose) writeInfo(`Deleted: ${file}`);
            } catch (e2) {
                writeWarn(`${file} is STILL locked by another process (${e2.message}).`);
                writeWarn("The database cannot be safely reset while main DB or WAL/SHM sidecar files remain locked.");
                writeWarn("Please close any active connections and try again.");
                process.exit(1);
            }
        }
    }
}
if (deletedCount > 0) writeSuccess(`Deleted ${deletedCount} file(s)`);
else writeInfo("No existing database files found");

// ============================================================================
// Step 2: Create fresh database from seed file
// ============================================================================
writeStep(2, totalSteps, 'Creating database from seed file...');

let step2Db;
let step2Failed = false;
try {
    mkdirSync(dirname(dbPath), { recursive: true });
    step2Db = new Database(dbPath);
    step2Db.pragma('trusted_schema = OFF');
    const sql = readFileSync(sqlFile, 'utf-8');
    step2Db.exec(sql);
    writeSuccess("Database created using Node.js (better-sqlite3)");
} catch (err) {
    if (err.message.includes('database is locked') || err.message.includes('SQLITE_BUSY') || err.message.includes('EBUSY')) {
        writeErr("Failed to reset database because it is locked by another process (likely your IDE or SQLite extension).");
        writeErr("Please close any active connections to the test database and try again.");
    } else {
        writeErr(`Failed to create database: ${err.message}`);
    }
    process.exitCode = 1;
    step2Failed = true;
} finally {
    step2Db?.close();
}

// Seed audit snapshot only when resetting the default test.db
if (isDefaultDbPath && !step2Failed) {
    try {
        if (!existsSync(snapshotDir)) {
            mkdirSync(snapshotDir, { recursive: true });
        }
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const snapshotFilename = `${timestamp}_sqlite_drop_view_seed_audit_test_view.snapshot.json.gz`;
        const snapshot = {
            metadata: {
                timestamp: new Date().toISOString(),
                tool: 'sqlite_drop_view',
                target: 'seed_audit_test_view',
                type: 'ddl',
                requestId: 'seed-request-id-0000',
                sizeBytes: 300
            },
            ddl: 'CREATE VIEW "seed_audit_test_view" AS SELECT 1 AS test'
        };
        const json = JSON.stringify(snapshot, null, 2);
        const finalJson = json.replace('"sizeBytes": 300', `"sizeBytes": ${Buffer.byteLength(json, 'utf8')}`);
        const compressed = gzipSync(Buffer.from(finalJson, 'utf8'));
        writeFileSync(join(snapshotDir, snapshotFilename), compressed);
        writeSuccess("Seeded 1 audit snapshot file");
    } catch (snapErr) {
        writeErr(`Failed to seed audit snapshot: ${snapErr.message}`);
        process.exitCode = 1;
    }
}

const logHelpers = { writeStep, writeSuccess, writeInfo, writeWarn, writeErr, c };

// ============================================================================
// Step 3: Verification
// ============================================================================
if (!skipVerify && !step2Failed) {
    verifyDatabase(dbPath, totalSteps, logHelpers);
}

// Encrypted copy (generated only when Step 2 succeeded, regardless of --skip-verify)
if (!step2Failed) {
    await createEncryptedCopy(dbPath, sqlFile, isDefaultDbPath, logHelpers);
} else {
    writeWarn("Skipping encrypted database copy because Step 2 failed.");
}

if (Number(process.exitCode ?? 0) !== 0) {
    console.log(`\n${c.red}========================================================${c.reset}`);
    console.log(`${c.red}              Reset Completed with Errors!               ${c.reset}`);
    console.log(`${c.red}========================================================${c.reset}\n`);
} else {
    console.log(`\n${c.green}========================================================${c.reset}`);
    console.log(`${c.green}                    Reset Complete!                      ${c.reset}`);
    console.log(`${c.green}========================================================${c.reset}\n`);
}
