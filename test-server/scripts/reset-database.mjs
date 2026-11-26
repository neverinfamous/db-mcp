import { existsSync, rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
    assertNotSymlink,
    killDbMcpProcesses,
    verifyDatabase,
    createEncryptedCopy,
} from './lib/reset-database-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const testServerRoot = dirname(__dirname);
const projectRoot = dirname(testServerRoot);

const esc = '\x1b';
const c = {
    cyan: `${esc}[36m`,
    white: `${esc}[37m`,
    green: `${esc}[32m`,
    gray: `${esc}[90m`,
    yellow: `${esc}[33m`,
    red: `${esc}[31m`,
    magenta: `${esc}[35m`,
    reset: `${esc}[0m`,
};

const writeStep = (step, total, msg) => console.log(`\n${c.cyan}[${step}/${total}] ${c.white}${msg}${c.reset}`);
const writeSuccess = (msg) => console.log(`  ${c.green}[OK]${c.reset} ${msg}`);
const writeInfo = (msg) => console.log(`  ${c.gray}--> ${msg}${c.reset}`);
const writeWarn = (msg) => console.log(`  ${c.yellow}[!]${c.reset} ${msg}`);
const writeErr = (msg) => console.error(`  ${c.red}[X]${c.reset} ${msg}`);
const logHelpers = { writeStep, writeSuccess, writeInfo, writeWarn, writeErr, c };

function validateDbPathValue(val, flagName) {
    if (!val || val.trim() === '' || val.startsWith('-')) {
        throw new Error(`Missing or blank value for ${flagName}`);
    }
    if (val.trim().toLowerCase() === ':memory:') {
        throw new Error(`Unsupported :memory: database path for ${flagName}`);
    }
    return val;
}

export function parseCliArgs(argv) {
    let dbPath = '';
    let skipVerify = false;
    let verbose = false;
    let endOfOptions = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!endOfOptions && arg === '--') {
            endOfOptions = true;
            continue;
        }
        if (!endOfOptions && (arg.startsWith('--db-path=') || arg.startsWith('-d='))) {
            const eqIdx = arg.indexOf('=');
            dbPath = validateDbPathValue(arg.slice(eqIdx + 1), arg.slice(0, eqIdx));
        } else if (!endOfOptions && (arg === '--db-path' || arg === '-d')) {
            dbPath = validateDbPathValue(argv[++i], arg);
        } else if (!endOfOptions && arg === '--skip-verify') {
            skipVerify = true;
        } else if (!endOfOptions && (arg === '--verbose' || arg === '-v')) {
            verbose = true;
        } else {
            throw new Error(
                `Unknown or unexpected argument: ${arg}. Supported flags: --db-path (-d), --skip-verify, --verbose (-v)`,
            );
        }
    }
    return { dbPath, skipVerify, verbose };
}

function normCase(name) {
    return process.platform === 'win32' ? name.toLowerCase() : name;
}

export function isAssociatedArtifact(file, dbBaseName, dbStem, encryptedBaseName, isDefaultDbPath) {
    const f = normCase(file);
    const base = normCase(dbBaseName);
    const stem = normCase(dbStem);
    const encBase = normCase(encryptedBaseName);
    if (f === base || f === encBase) return false;
    if (
        f === `${base}-wal` || f === `${base}-shm` || f === `${base}-journal` ||
        f === `${encBase}-wal` || f === `${encBase}-shm` || f === `${encBase}-journal`
    ) {
        return false;
    }
    const isBackupExt =
        f.endsWith('.db') || f.endsWith('.bak') ||
        f.endsWith('-wal') || f.endsWith('-shm') || f.endsWith('-journal');
    if (!isBackupExt) return false;
    return (
        f.startsWith(`${base}.`) ||
        f.startsWith(`${stem}_backup`) ||
        f.startsWith(`${stem}-backup`) ||
        (isDefaultDbPath ? f.startsWith('backup_') : f.startsWith(`backup_${stem}`))
    );
}
function removeWithLockRetry(filePath, isDefaultDbPath, lockState, messagePrefix) {
    try {
        rmSync(filePath, { force: true });
        return { ok: true };
    } catch (err) {
        const code = err?.code;
        if (isDefaultDbPath && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && !lockState.killed) {
            writeWarn(`${messagePrefix} ${filePath} (locked). Attempting to kill db-mcp processes...`);
            killDbMcpProcesses(writeWarn);
            lockState.killed = true;
            try {
                rmSync(filePath, { force: true });
                return { ok: true };
            } catch (retryErr) {
                return { ok: false, error: retryErr };
            }
        }
        return { ok: false, error: err };
    }
}

function cleanupBackups(dbDir, dbBaseName, dbStem, encryptedBaseName, isDefaultDbPath, verbose) {
    if (!existsSync(dbDir)) return;
    try {
        const files = readdirSync(dbDir);
        let backupCount = 0;
        const lockState = { killed: false };
        for (const file of files) {
            if (!isAssociatedArtifact(file, dbBaseName, dbStem, encryptedBaseName, isDefaultDbPath)) continue;
            const res = removeWithLockRetry(join(dbDir, file), isDefaultDbPath, lockState, 'Could not delete');
            if (res.ok) {
                if (verbose) writeInfo(`Deleted backup: ${file}`);
                backupCount++;
            } else {
                writeWarn(`Failed to delete backup artifact ${file}: ${res.error.message}`);
            }
        }
        if (backupCount > 0) writeSuccess(`Cleaned up ${backupCount} backup file(s)`);
    } catch (e) {
        writeWarn(`Failed to clean backup files: ${e.message}`);
    }
}

function cleanupSnapshotsAndDumps(snapshotDir, verbose) {
    if (existsSync(snapshotDir)) {
        try {
            let snapshotCount = 0;
            for (const file of readdirSync(snapshotDir)) {
                if (!file.endsWith('.snapshot.json.gz')) continue;
                rmSync(join(snapshotDir, file), { force: true });
                if (verbose) writeInfo(`Deleted snapshot: ${file}`);
                snapshotCount++;
            }
            if (snapshotCount > 0) writeSuccess(`Cleaned up ${snapshotCount} audit snapshot file(s)`);
        } catch (e) {
            writeWarn(`Failed to clean snapshots: ${e.message}`);
        }
    }
    try {
        let dumpCount = 0;
        for (const file of readdirSync(testServerRoot)) {
            if (!file.endsWith('.sql') || file === 'test-database.sql') continue;
            rmSync(join(testServerRoot, file), { force: true });
            if (verbose) writeInfo(`Deleted dump: ${file}`);
            dumpCount++;
        }
        if (dumpCount > 0) writeSuccess(`Cleaned up ${dumpCount} dump file(s)`);
    } catch (e) {
        writeWarn(`Failed to clean dump files: ${e.message}`);
    }
}

function deleteMainDbFiles(dbPath, isDefaultDbPath, verbose) {
    const filesToDelete = [dbPath, `${dbPath}-shm`, `${dbPath}-wal`, `${dbPath}-journal`];
    let deletedCount = 0;
    const lockState = { killed: false };
    for (const file of filesToDelete) {
        if (!existsSync(file)) continue;
        const res = removeWithLockRetry(file, isDefaultDbPath, lockState, 'Could not delete');
        if (res.ok) {
            deletedCount++;
            if (verbose) writeInfo(`Deleted: ${file}`);
            continue;
        }
        writeErr(`${file} is STILL locked by another process (${res.error.message}).`);
        writeErr('The database cannot be safely reset while main DB or WAL/SHM sidecar files remain locked.');
        writeErr('Please close any active connections and try again.');
        return false;
    }
    if (deletedCount > 0) writeSuccess(`Deleted ${deletedCount} file(s)`);
    else writeInfo('No existing database files found');
    return true;
}

function seedFreshDatabase(dbPath, sqlFile, skipVerify) {
    let step2Db;
    try {
        assertNotSymlink(dbPath, 'database');
        mkdirSync(dirname(dbPath), { recursive: true });
        step2Db = new Database(dbPath);
        step2Db.pragma('trusted_schema = OFF');
        step2Db.exec(readFileSync(sqlFile, 'utf-8'));
        if (skipVerify) {
            const cp = step2Db.pragma('wal_checkpoint(TRUNCATE)');
            const busy = Array.isArray(cp) && cp[0] && typeof cp[0].busy === 'number' ? cp[0].busy : 1;
            if (busy !== 0) {
                throw new Error(`WAL checkpoint remained busy (busy=${busy})`);
            }
        }
        writeSuccess('Database created using Node.js (better-sqlite3)');
        return true;
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('database is locked') || msg.includes('SQLITE_BUSY') || msg.includes('EBUSY')) {
            writeErr('Failed to reset database because it is locked by another process (likely your IDE or SQLite extension).');
            writeErr('Please close any active connections to the test database and try again.');
        } else {
            writeErr(`Failed to create database: ${msg}`);
        }
        process.exitCode = 1;
        return false;
    } finally {
        step2Db?.close();
    }
}

function seedAuditSnapshot(snapshotDir) {
    try {
        assertNotSymlink(snapshotDir, 'snapshot directory');
        if (!existsSync(snapshotDir)) {
            mkdirSync(snapshotDir, { recursive: true });
        }
        const nowIso = new Date().toISOString();
        const snapshotFilename = `${nowIso.replace(/[:.]/g, '-')}_sqlite_drop_view_seed_audit_test_view.snapshot.json.gz`;
        const snapshotPath = join(snapshotDir, snapshotFilename);
        assertNotSymlink(snapshotPath, 'snapshot file');
        const snapshot = {
            metadata: {
                timestamp: nowIso,
                tool: 'sqlite_drop_view',
                target: 'seed_audit_test_view',
                type: 'ddl',
                requestId: 'seed-request-id-0000',
                sizeBytes: 0,
            },
            ddl: 'CREATE VIEW "seed_audit_test_view" AS SELECT 1 AS test',
        };
        let json = JSON.stringify(snapshot, null, 2);
        snapshot.metadata.sizeBytes = Buffer.byteLength(json, 'utf8');
        json = JSON.stringify(snapshot, null, 2);
        if (Buffer.byteLength(json, 'utf8') !== snapshot.metadata.sizeBytes) {
            snapshot.metadata.sizeBytes = Buffer.byteLength(json, 'utf8');
            json = JSON.stringify(snapshot, null, 2);
        }
        writeFileSync(snapshotPath, gzipSync(Buffer.from(json, 'utf8')));
        writeSuccess('Seeded 1 audit snapshot file');
    } catch (snapErr) {
        writeErr(`Failed to seed audit snapshot: ${snapErr.message}`);
        process.exitCode = 1;
    }
}

function printSummaryBanner() {
    if (Number(process.exitCode ?? 0) !== 0) {
        console.log(`\n${c.red}========================================================${c.reset}`);
        console.log(`${c.red}              Reset Completed with Errors!               ${c.reset}`);
        console.log(`${c.red}========================================================${c.reset}\n`);
    } else {
        console.log(`\n${c.green}========================================================${c.reset}`);
        console.log(`${c.green}                    Reset Complete!                      ${c.reset}`);
        console.log(`${c.green}========================================================${c.reset}\n`);
    }
}

async function main() {
    let parsed;
    try {
        parsed = parseCliArgs(process.argv.slice(2));
    } catch (err) {
        writeErr(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
        return;
    }
    const defaultDbPath = resolve(projectRoot, 'data', 'test.db');
    const dbPath = parsed.dbPath || defaultDbPath;
    const isDefaultDbPath = normCase(resolve(dbPath)) === normCase(defaultDbPath);
    const sqlFile = join(testServerRoot, 'test-database.sql');
    const totalSteps = parsed.skipVerify ? 2 : 3;

    console.log(`\n${c.magenta}========================================================${c.reset}`);
    console.log(`${c.magenta}            DB-MCP Test Database Reset                   ${c.reset}`);
    console.log(`${c.magenta}========================================================${c.reset}`);
    if (!existsSync(sqlFile)) {
        writeErr(`test-database.sql not found at: ${sqlFile}`);
        process.exitCode = 1;
        printSummaryBanner();
        return;
    }
    console.log(`\n${c.gray}Script directory: ${__dirname}${c.reset}`);
    console.log(`${c.gray}Database path: ${dbPath}${c.reset}`);
    console.log(`${c.green}SQL seed file: ${sqlFile}${c.reset}`);

    writeStep(1, totalSteps, 'Cleaning up test artifacts and deleting database...');
    const dbBaseName = basename(dbPath);
    const dbStem = dbBaseName.replace(/\.db$/i, '');
    const encryptedBaseName = /\.db$/i.test(dbBaseName)
        ? dbBaseName.replace(/\.db$/i, '-encrypted.db')
        : `${dbBaseName}-encrypted.db`;
    cleanupBackups(dirname(dbPath), dbBaseName, dbStem, encryptedBaseName, isDefaultDbPath, parsed.verbose);
    const snapshotDir = join(projectRoot, 'logs', 'snapshots');
    if (isDefaultDbPath) cleanupSnapshotsAndDumps(snapshotDir, parsed.verbose);
    if (!deleteMainDbFiles(dbPath, isDefaultDbPath, parsed.verbose)) {
        process.exitCode = 1;
        printSummaryBanner();
        return;
    }

    writeStep(2, totalSteps, 'Creating database from seed file...');
    const step2Succeeded = seedFreshDatabase(dbPath, sqlFile, parsed.skipVerify);
    if (isDefaultDbPath && step2Succeeded) seedAuditSnapshot(snapshotDir);
    const snapshotSucceeded = Number(process.exitCode ?? 0) === 0;
    if (!parsed.skipVerify && step2Succeeded) verifyDatabase(dbPath, totalSteps, logHelpers);
    const verifySucceeded = Number(process.exitCode ?? 0) === 0;
    if (step2Succeeded && verifySucceeded) {
        await createEncryptedCopy(dbPath, sqlFile, isDefaultDbPath, logHelpers);
    } else if (!step2Succeeded) {
        writeWarn('Skipping encrypted database copy because Step 2 failed.');
    } else if (!snapshotSucceeded) {
        writeWarn('Skipping encrypted database copy because audit snapshot seeding failed.');
    } else {
        writeWarn('Skipping encrypted database copy because verification failed.');
    }
    printSummaryBanner();
}

const isMain =
    Boolean(process.argv[1]) &&
    normCase(resolve(process.argv[1])) === normCase(resolve(__filename));
if (isMain) {
    await main();
}
