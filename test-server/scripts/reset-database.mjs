import { existsSync, rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

import { execSync } from 'node:child_process';

function killDbMcpProcesses() {
    try {
        if (process.platform === 'win32') {
            const output = execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \'Name=\'\'node.exe\'\'\' | Select-Object CommandLine, ProcessId | ConvertTo-Csv -NoTypeInformation"', { encoding: 'utf-8' });
            if (output && output.trim()) {
                const lines = output.trim().split('\n');
                let killed = 0;
                for (let i = 1; i < lines.length; i++) { // Skip header
                    const line = lines[i];
                    const lowerLine = line.toLowerCase();
                    if (lowerLine.includes('db-mcp/dist/cli.js') || lowerLine.includes('db-mcp\\\\dist\\\\cli.js') || lowerLine.includes('db-mcp\\dist\\cli.js')) {
                        const match = line.match(/"(\d+)"\r?$/);
                        if (match) {
                            const pid = match[1];
                            if (pid && !isNaN(parseInt(pid))) {
                                try {
                                    execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
                                    killed++;
                                } catch (killErr) {
                                    writeWarn(`Failed to kill PID ${pid}: ${killErr.message}`);
                                }
                            }
                        }
                    }
                }
                if (killed > 0) writeWarn(`Killed ${killed} orphaned db-mcp node process(es) holding file locks`);
            }
        }
    } catch (procErr) {
        writeWarn(`Unable to enumerate db-mcp processes: ${procErr.message}`);
    }
}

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
const writeErr = (msg) => console.log(`  ${c.red}[X]${c.reset} ${msg}`);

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

const isDefaultDbPath = !dbPath;
if (!dbPath) {
    dbPath = join(projectRoot, 'data', 'test.db');
}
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
        return true;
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
                if ((errCode === 'EBUSY' || errCode === 'EPERM' || errCode === 'EACCES') && !killedForLock) {
                    writeWarn(`Could not delete ${file} (locked). Attempting to kill db-mcp processes...`);
                    killDbMcpProcesses();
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
            if (!killedForLock) {
                writeWarn(`Could not delete ${file} (may be locked). Attempting to kill db-mcp processes...`);
                killDbMcpProcesses();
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
}

// ============================================================================
// Step 3: Verification
// ============================================================================
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

if (!skipVerify && !step2Failed) {
    writeStep(3, totalSteps, 'Verifying database...');

    const expectedTables = {
        "test_products": 16,
        "test_orders": 20,
        "test_jsonb_docs": 6,
        "test_articles": 8,
        "test_users": 9,
        "test_measurements": 200,
        "test_embeddings": 20,
        "test_locations": 15,
        "test_categories": 17,
        "test_events": 100,
        "test_without_rowid": 1,
        "test_view_jsonb_docs": 6,
        "test_cycle_a": 0,
        "test_cycle_b": 0,
        "test_wide_table": 0,
        "test_no_pk_large": 3,
        "test_fk_parent": 0,
        "test_fk_child1": 0,
        "test_empty_bloat": 0,
        "test_json_docs": 6,
        "test_edge_case": 2
    };

    const knownSystemTables = [
        "sqlite_sequence", "sqlite_stat1", "sqlite_stat4",
        "ElementaryGeometries", "KNN2", "SpatialIndex",
        "data_licenses", "geometry_columns", "geometry_columns_auth",
        "geometry_columns_field_infos", "geometry_columns_statistics",
        "geometry_columns_time", "spatial_ref_sys", "spatial_ref_sys_aux",
        "spatialite_history", "sql_statements_log",
        "views_geometry_columns", "views_geometry_columns_auth",
        "views_geometry_columns_field_infos", "views_geometry_columns_statistics",
        "virts_geometry_columns", "virts_geometry_columns_auth",
        "virts_geometry_columns_field_infos", "virts_geometry_columns_statistics",
        "geom_cols_ref_sys", "spatial_ref_sys_all",
        "vector_layers", "vector_layers_auth",
        "vector_layers_field_infos", "vector_layers_statistics",
        "test_articles_fts", "test_articles_fts_config", "test_articles_fts_content",
        "test_articles_fts_data", "test_articles_fts_docsize", "test_articles_fts_idx",
        "test_embeddings_fts", "test_embeddings_fts_config", "test_embeddings_fts_content",
        "test_embeddings_fts_data", "test_embeddings_fts_docsize", "test_embeddings_fts_idx",
        'weird " fts name', 'weird " fts name_config', 'weird " fts name_content',
        'weird " fts name_data', 'weird " fts name_docsize', 'weird " fts name_idx',
        "_mcp_migrations", "dot.test", "stress_dot.test"
    ];

    let db;
    try {
        db = new Database(dbPath);
        db.pragma('trusted_schema = OFF');
        const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all();
        const existingObjects = new Set(rows.map((r) => r.name));
        
        console.log(`\n${c.yellow}  Table verification:${c.reset}`);
        let allPassed = true;
        
        for (const [name, expected] of Object.entries(expectedTables)) {
            if (!existingObjects.has(name)) {
                console.log(`    ${c.red}[fail] ${name} (missing table/view)${c.reset}`);
                allPassed = false;
                continue;
            }
            const count = db.prepare(`SELECT COUNT(*) as cnt FROM ${quoteIdent(name)}`).get().cnt;
            if (count === expected) {
                console.log(`    ${c.green}[pass] ${name} (${count} rows)${c.reset}`);
            } else {
                console.log(`    ${c.red}[fail] ${name} (expected ${expected}, got ${count})${c.reset}`);
                allPassed = false;
            }
        }
        
        if (allPassed) {
            writeSuccess("All tables verified successfully");
        } else {
            writeErr("Some tables have unexpected row counts");
            process.exitCode = 1;
        }

        // Artifact check
        console.log(`\n${c.yellow}  Artifact check:${c.reset}`);
        const allTables = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all();
        
        const temporaryTables = [];
        const unexpectedTables = [];
        
        for (const t of allTables) {
            const isExpected = Object.hasOwn(expectedTables, t.name) || knownSystemTables.includes(t.name);
            if (!isExpected) {
                if (t.name.startsWith('stress_') || t.name.startsWith('idx_stress_') || t.name.startsWith('temp_') || t.name.startsWith('idx_temp_')) {
                    temporaryTables.push(t);
                } else {
                    unexpectedTables.push(t);
                }
            }
        }

        const allObjectsToDrop = [...temporaryTables, ...unexpectedTables];
        if (allObjectsToDrop.length > 0) {
            if (unexpectedTables.length > 0) writeWarn(`Found ${unexpectedTables.length} unexpected table(s) - stale test artifacts:`);
            if (temporaryTables.length > 0) writeInfo(`Found ${temporaryTables.length} temporary test table(s) (stress_*, temp_*) - cleaning up:`);
            
            const unexpectedNames = new Set(unexpectedTables.map((t) => t.name));
            const dropSql = (obj) =>
                obj.type === 'view'
                    ? `DROP VIEW IF EXISTS ${quoteIdent(obj.name)}`
                    : `DROP TABLE IF EXISTS ${quoteIdent(obj.name)}`;

            db.pragma('foreign_keys = OFF');
            // First pass (primary tables and views)
            for (const obj of allObjectsToDrop) {
                if (!obj.name.match(/_(data|idx|docsize|config|content|node|parent|rowid)$/)) {
                    const isUnexpected = unexpectedNames.has(obj.name);
                    const prefix = isUnexpected ? "[dropping]" : "[cleaning temp]";
                    const col = isUnexpected ? c.yellow : c.cyan;
                    console.log(`    ${col}${prefix} ${obj.name}${c.reset}`);
                    try {
                        db.exec(dropSql(obj));
                    } catch (dropErr) {
                        writeErr(`Failed to drop ${obj.type} ${obj.name}: ${dropErr.message}`);
                        process.exitCode = 1;
                    }
                }
            }
            // Second pass (shadow tables)
            for (const obj of allObjectsToDrop) {
                if (obj.name.match(/_(data|idx|docsize|config|content|node|parent|rowid)$/)) {
                    const isUnexpected = unexpectedNames.has(obj.name);
                    const prefix = isUnexpected ? "[dropping shadow]" : "[cleaning temp shadow]";
                    const col = isUnexpected ? c.yellow : c.cyan;
                    console.log(`    ${col}${prefix} ${obj.name}${c.reset}`);
                    try {
                        db.exec(dropSql(obj));
                    } catch (dropErr) {
                        writeErr(`Failed to drop shadow ${obj.type} ${obj.name}: ${dropErr.message}`);
                        process.exitCode = 1;
                    }
                }
            }
            db.pragma('foreign_keys = ON');
            
            if (unexpectedTables.length > 0) writeSuccess("Cleaned up stale test artifacts");
            else writeSuccess("Cleaned up temporary test tables");
        } else {
            writeSuccess("No stale test artifacts found");
        }

        console.log(`\n${c.yellow}  Checkpointing WAL file...${c.reset}`);
        const cpResult = db.pragma('wal_checkpoint(TRUNCATE)');
        const cpBusy = Array.isArray(cpResult) && cpResult[0] && typeof cpResult[0].busy === 'number' ? cpResult[0].busy : 1;
        if (cpBusy !== 0) {
            writeErr(`WAL checkpoint remained busy (busy=${cpBusy})`);
            process.exitCode = 1;
        } else {
            writeSuccess("WAL checkpointed to main database file");
        }

    } catch (e) {
        writeErr(`Verification failed: ${e.message}`);
        process.exitCode = 1;
    } finally {
        db?.close();
    }
}

// Encrypted copy (generated only when Step 2 succeeded, regardless of --skip-verify)
if (!step2Failed) {
console.log(`\n${c.yellow}  Generating encrypted database copy...${c.reset}`);
const encryptedDbPath = /\.db$/i.test(dbPath)
    ? dbPath.replace(/\.db$/i, '-encrypted.db')
    : `${dbPath}-encrypted.db`;

// Clean up old encrypted db
const encryptFilesToDelete = [encryptedDbPath, `${encryptedDbPath}-shm`, `${encryptedDbPath}-wal`, `${encryptedDbPath}-journal`];
let killedForEncryptedLock = false;
let encryptedCleanupFailed = false;
for (const f of encryptFilesToDelete) {
    if (existsSync(f)) {
        try {
            rmSync(f, { force: true });
        } catch (e) {
            if (!killedForEncryptedLock) {
                writeWarn(`Could not delete ${f} (may be locked). Attempting to kill db-mcp processes...`);
                killDbMcpProcesses();
                killedForEncryptedLock = true;
            }
            try {
                rmSync(f, { force: true });
            } catch (e2) {
                writeErr(`Failed to delete existing encrypted database file ${f} (it is STILL locked by your IDE/MCP server: ${e2.message}). Please stop the server and try again.`);
                process.exitCode = 1;
                encryptedCleanupFailed = true;
                break;
            }
        }
    }
}

let key = process.env.DB_ENCRYPTION_KEY || process.env.DB_ENCRYPTION_KEY_HEX;
let isHexKey = !process.env.DB_ENCRYPTION_KEY && Boolean(process.env.DB_ENCRYPTION_KEY_HEX);

// Check MCP_CONFIG_PATH (or default ~/.gemini/config/mcp_config.json) for encryption key
if (!key) {
    try {
        const mcpConfigPath =
            process.env.MCP_CONFIG_PATH ||
            join(homedir(), '.gemini', 'config', 'mcp_config.json');
        if (existsSync(mcpConfigPath)) {
            const content = readFileSync(mcpConfigPath, 'utf8');
            const config = JSON.parse(content);
            if (config.mcpServers && config.mcpServers['db-mcp'] && config.mcpServers['db-mcp'].env) {
                const env = config.mcpServers['db-mcp'].env;
                if (env.DB_ENCRYPTION_KEY) {
                    key = env.DB_ENCRYPTION_KEY;
                    isHexKey = false;
                } else if (env.DB_ENCRYPTION_KEY_HEX) {
                    key = env.DB_ENCRYPTION_KEY_HEX;
                    isHexKey = true;
                }
            }
        }
    } catch (cfgErr) {
        writeWarn(`Unable to read MCP config for encryption key: ${cfgErr.message}`);
    }
}

if (!key && process.env.ADAMIC_SECRETS_ENV) {
    try {
        const secretsPath = process.env.ADAMIC_SECRETS_ENV;
        if (existsSync(secretsPath)) {
            const content = readFileSync(secretsPath, 'utf8').replace(/^\uFEFF/, '');
            const parsedMatches = [];
            for (const lineMatch of content.matchAll(/^DB_ENCRYPTION_KEY(_HEX)?=(.+)$/gm)) {
                const trimmed = lineMatch[2].trim();
                const rawVal = trimmed.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1').trim();
                if (rawVal !== "x''" && rawVal !== "''" && rawVal !== "") {
                    parsedMatches.push({ val: rawVal, isHex: Boolean(lineMatch[1]) });
                }
            }
            if (parsedMatches.length > 0) {
                const chosen = parsedMatches[parsedMatches.length - 1];
                key = chosen.val;
                isHexKey = chosen.isHex;
            }
        }
    } catch (secErr) {
        writeWarn(`Unable to read secrets file for encryption key: ${secErr.message}`);
    }
}

if (encryptedCleanupFailed) {
    // Error already logged and process.exitCode = 1 set
} else if (!key) {
    writeInfo("Skipping encrypted database copy (no DB_ENCRYPTION_KEY found)");
} else {
    let cipherDb;
    try {
        const hexLiteralMatch = key.match(/^x'([0-9a-fA-F]+)'$/i);
        const normalizedHex = hexLiteralMatch ? hexLiteralMatch[1] : (isHexKey ? key : null);
        const { default: CipherDatabase } = await import('better-sqlite3-multiple-ciphers');
        cipherDb = new CipherDatabase(encryptedDbPath);
        if (normalizedHex !== null) {
            if (!/^[0-9a-fA-F]+$/.test(normalizedHex) || normalizedHex.length % 2 !== 0) {
                throw new Error('DB_ENCRYPTION_KEY_HEX must be an even-length hexadecimal string');
            }
            cipherDb.pragma(`key = "x'${normalizedHex}'"`);
        } else {
            const escapedKey = key.replace(/"/g, '""');
            cipherDb.pragma(`key = "${escapedKey}"`);
        }
        cipherDb.pragma('trusted_schema = OFF');
        const sql = readFileSync(sqlFile, 'utf-8');
        cipherDb.exec(sql);
        writeSuccess(`Created encrypted database copy at: ${encryptedDbPath}`);
    } catch (e) {
        writeErr(`Failed to encrypt copy: ${e.message}`);
        process.exitCode = 1;
    } finally {
        cipherDb?.close();
    }
}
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
