import { existsSync, lstatSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';

export const SHADOW_TABLE_RE = /_(data|idx|docsize|config|content|node|parent|rowid)$/;

export function assertNotSymlink(filePath, label) {
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
        throw new Error(`Refusing to follow symlink for ${label}: ${filePath}`);
    }
}

export function runIntegrityAndFkChecks(db, log) {
    const { writeSuccess, writeErr, c } = log;
    console.log(`\n${c.yellow}  Integrity & foreign key checks...${c.reset}`);
    const ic = db.pragma('integrity_check');
    const icOk = Array.isArray(ic) && ic.length === 1 && ic[0]?.integrity_check === 'ok';
    if (!icOk) {
        writeErr(`PRAGMA integrity_check failed: ${JSON.stringify(ic)}`);
        return false;
    }
    writeSuccess('PRAGMA integrity_check passed (ok)');
    const fkc = db.pragma('foreign_key_check');
    if (Array.isArray(fkc) && fkc.length > 0) {
        writeErr(`PRAGMA foreign_key_check found ${fkc.length} violation(s): ${JSON.stringify(fkc)}`);
        return false;
    }
    writeSuccess('PRAGMA foreign_key_check passed (0 violations)');
    return true;
}

function killPid(pid, writeWarn) {
    try {
        execFileSync('taskkill', ['/F', '/PID', String(pid)], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5000,
        });
        return true;
    } catch (killErr) {
        writeWarn(`Failed to kill PID ${pid}: ${killErr.message}`);
        return false;
    }
}

const DB_MCP_CLI_RE = /(?:^|[/\\])db-mcp[/\\]dist[/\\]cli\.js(?:\s|"|'|$)/i;

export function killDbMcpProcesses(writeWarn) {
    if (process.platform !== 'win32') {
        writeWarn('Automatic db-mcp process termination is only supported on Windows; stop any running db-mcp server manually.');
        return;
    }
    try {
        const output = execFileSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-Command',
                "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object CommandLine, ProcessId | ConvertTo-Json -Compress",
            ],
            { encoding: 'utf-8', windowsHide: true, timeout: 10000 },
        ).trim();
        if (!output) return;
        const parsed = JSON.parse(output);
        const procs = Array.isArray(parsed) ? parsed : [parsed];
        let killed = 0;
        for (const proc of procs) {
            const cmd = typeof proc?.CommandLine === 'string' ? proc.CommandLine : '';
            const pid = Number(proc?.ProcessId);
            if (!DB_MCP_CLI_RE.test(cmd) || !Number.isSafeInteger(pid) || pid <= 0) continue;
            if (pid === process.pid || pid === process.ppid) continue;
            if (killPid(pid, writeWarn)) killed++;
        }
        if (killed > 0) writeWarn(`Killed ${killed} orphaned db-mcp node process(es) holding file locks`);
    } catch (procErr) {
        writeWarn(`Unable to enumerate db-mcp processes: ${procErr.message}`);
    }
}

const EXPECTED_TABLES = {
    test_products: 16,
    test_orders: 20,
    test_jsonb_docs: 6,
    test_articles: 8,
    test_users: 9,
    test_measurements: 200,
    test_embeddings: 20,
    test_locations: 15,
    test_categories: 17,
    test_events: 100,
    test_without_rowid: 1,
    test_view_jsonb_docs: 6,
    test_cycle_a: 0,
    test_cycle_b: 0,
    test_wide_table: 0,
    test_no_pk_large: 3,
    test_fk_parent: 0,
    test_fk_child1: 0,
    test_empty_bloat: 0,
    test_json_docs: 6,
    test_edge_case: 2,
};

const KNOWN_SYSTEM_TABLES = [
    'sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4',
    'ElementaryGeometries', 'KNN2', 'SpatialIndex',
    'data_licenses', 'geometry_columns', 'geometry_columns_auth',
    'geometry_columns_field_infos', 'geometry_columns_statistics',
    'geometry_columns_time', 'spatial_ref_sys', 'spatial_ref_sys_aux',
    'spatialite_history', 'sql_statements_log',
    'views_geometry_columns', 'views_geometry_columns_auth',
    'views_geometry_columns_field_infos', 'views_geometry_columns_statistics',
    'virts_geometry_columns', 'virts_geometry_columns_auth',
    'virts_geometry_columns_field_infos', 'virts_geometry_columns_statistics',
    'geom_cols_ref_sys', 'spatial_ref_sys_all',
    'vector_layers', 'vector_layers_auth',
    'vector_layers_field_infos', 'vector_layers_statistics',
    'test_articles_fts', 'test_articles_fts_config', 'test_articles_fts_content',
    'test_articles_fts_data', 'test_articles_fts_docsize', 'test_articles_fts_idx',
    'test_embeddings_fts', 'test_embeddings_fts_config', 'test_embeddings_fts_content',
    'test_embeddings_fts_data', 'test_embeddings_fts_docsize', 'test_embeddings_fts_idx',
    'weird " fts name', 'weird " fts name_config', 'weird " fts name_content',
    'weird " fts name_data', 'weird " fts name_docsize', 'weird " fts name_idx',
    '_mcp_migrations', 'dot.test', 'stress_dot.test',
];

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

function verifyExpectedTables(db, existingObjects, c) {
    console.log(`\n${c.yellow}  Table verification:${c.reset}`);
    let allPassed = true;
    for (const [name, expected] of Object.entries(EXPECTED_TABLES)) {
        if (!existingObjects.has(name)) {
            console.log(`    ${c.red}[fail] ${name} (missing table/view)${c.reset}`);
            allPassed = false;
            continue;
        }
        const row = db.prepare(`SELECT COUNT(*) as cnt FROM ${quoteIdent(name)}`).get();
        const count = row?.cnt ?? 0;
        if (count === expected) {
            console.log(`    ${c.green}[pass] ${name} (${count} rows)${c.reset}`);
        } else {
            console.log(`    ${c.red}[fail] ${name} (expected ${expected}, got ${count})${c.reset}`);
            allPassed = false;
        }
    }
    return allPassed;
}

function dropObjectsPass(db, objects, unexpectedNames, shadowPass, log) {
    const { writeErr, c } = log;
    let allSucceeded = true;
    for (const obj of objects) {
        if (SHADOW_TABLE_RE.test(obj.name) !== shadowPass) continue;
        const isUnexpected = unexpectedNames.has(obj.name);
        const label = shadowPass
            ? (isUnexpected ? '[dropping shadow]' : '[cleaning temp shadow]')
            : (isUnexpected ? '[dropping]' : '[cleaning temp]');
        console.log(`    ${isUnexpected ? c.yellow : c.cyan}${label} ${obj.name}${c.reset}`);
        const sql = obj.type === 'view'
            ? `DROP VIEW IF EXISTS ${quoteIdent(obj.name)}`
            : `DROP TABLE IF EXISTS ${quoteIdent(obj.name)}`;
        try {
            db.exec(sql);
        } catch (dropErr) {
            writeErr(`Failed to drop ${shadowPass ? 'shadow ' : ''}${obj.type} ${obj.name}: ${dropErr.message}`);
            process.exitCode = 1;
            allSucceeded = false;
        }
    }
    return allSucceeded;
}

function dropStaleObjects(db, allTables, log) {
    const { writeSuccess, writeInfo, writeWarn, writeErr, c } = log;
    console.log(`\n${c.yellow}  Artifact check:${c.reset}`);
    const temporaryTables = [];
    const unexpectedTables = [];
    for (const t of allTables) {
        if (Object.hasOwn(EXPECTED_TABLES, t.name) || KNOWN_SYSTEM_TABLES.includes(t.name)) continue;
        if (
            t.name.startsWith('stress_') || t.name.startsWith('idx_stress_') ||
            t.name.startsWith('temp_') || t.name.startsWith('idx_temp_')
        ) {
            temporaryTables.push(t);
        } else {
            unexpectedTables.push(t);
        }
    }
    const allObjectsToDrop = [...temporaryTables, ...unexpectedTables];
    if (allObjectsToDrop.length === 0) {
        writeSuccess('No stale test artifacts found');
        return;
    }
    if (unexpectedTables.length > 0) writeWarn(`Found ${unexpectedTables.length} unexpected table(s) - stale test artifacts:`);
    if (temporaryTables.length > 0) writeInfo(`Found ${temporaryTables.length} temporary test table(s) (stress_*, temp_*) - cleaning up:`);
    const unexpectedNames = new Set(unexpectedTables.map((t) => t.name));
    let pass1Ok = false;
    let pass2Ok = false;
    db.pragma('foreign_keys = OFF');
    try {
        pass1Ok = dropObjectsPass(db, allObjectsToDrop, unexpectedNames, false, log);
        pass2Ok = dropObjectsPass(db, allObjectsToDrop, unexpectedNames, true, log);
    } finally {
        db.pragma('foreign_keys = ON');
    }
    if (pass1Ok && pass2Ok) {
        writeSuccess(unexpectedTables.length > 0 ? 'Cleaned up stale test artifacts' : 'Cleaned up temporary test tables');
    } else {
        writeErr('One or more stale test artifacts failed to drop');
    }
}

export function verifyDatabase(dbPath, totalSteps, log) {
    const { writeStep, writeSuccess, writeErr, c } = log;
    writeStep(3, totalSteps, 'Verifying database...');
    let db;
    try {
        assertNotSymlink(dbPath, 'database');
        db = new Database(dbPath);
        db.pragma('trusted_schema = OFF');
        const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all();
        const existingObjects = new Set(rows.map((r) => r.name));
        if (verifyExpectedTables(db, existingObjects, c)) {
            writeSuccess('All tables verified successfully');
        } else {
            writeErr('Some tables have unexpected row counts');
            process.exitCode = 1;
        }
        const allTables = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all();
        dropStaleObjects(db, allTables, log);
        if (!runIntegrityAndFkChecks(db, log)) {
            process.exitCode = 1;
        }
        console.log(`\n${c.yellow}  Checkpointing WAL file...${c.reset}`);
        const cpResult = db.pragma('wal_checkpoint(TRUNCATE)');
        const cpBusy = Array.isArray(cpResult) && cpResult[0] && typeof cpResult[0].busy === 'number' ? cpResult[0].busy : 1;
        if (cpBusy !== 0) {
            writeErr(`WAL checkpoint remained busy (busy=${cpBusy})`);
            process.exitCode = 1;
        } else {
            writeSuccess('WAL checkpointed to main database file');
        }
    } catch (e) {
        writeErr(`Verification failed: ${e.message}`);
        process.exitCode = 1;
    } finally {
        db?.close();
    }
}

export function normalizeKeyValue(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === "''" || trimmed === "x''") return null;
    return trimmed;
}

export function unquoteSingleLayer(trimmed) {
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return trimmed.slice(1, -1).trim();
    }
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

export function parseSecretsEnvKey(secretsPath, writeWarn) {
    let rawKey = null;
    let hexKey = null;
    try {
        assertNotSymlink(secretsPath, 'secrets file');
        if (!existsSync(secretsPath)) return { key: null, isHexKey: false };
        const content = readFileSync(secretsPath, 'utf8').replace(/^\uFEFF/, '');
        for (const lineMatch of content.matchAll(/^DB_ENCRYPTION_KEY(_HEX)?=(.*)$/gm)) {
            const candidate = normalizeKeyValue(unquoteSingleLayer(lineMatch[2].trim()));
            if (lineMatch[1]) {
                hexKey = candidate;
            } else {
                rawKey = candidate;
            }
        }
    } catch (secErr) {
        writeWarn(`Unable to read secrets file for encryption key: ${secErr.message}`);
    }
    if (rawKey !== null) return { key: rawKey, isHexKey: false };
    if (hexKey !== null) return { key: hexKey, isHexKey: true };
    return { key: null, isHexKey: false };
}

function resolveMcpConfigKey(writeWarn) {
    try {
        const mcpConfigPath = process.env.MCP_CONFIG_PATH || join(homedir(), '.gemini', 'config', 'mcp_config.json');
        assertNotSymlink(mcpConfigPath, 'MCP config file');
        if (!existsSync(mcpConfigPath)) return null;
        const config = JSON.parse(readFileSync(mcpConfigPath, 'utf8'));
        const env = config?.mcpServers?.['db-mcp']?.env;
        if (!env || typeof env !== 'object') return null;
        const rawKey = normalizeKeyValue(env.DB_ENCRYPTION_KEY);
        if (rawKey) return { key: rawKey, isHexKey: false };
        const rawHex = normalizeKeyValue(env.DB_ENCRYPTION_KEY_HEX);
        if (rawHex) return { key: rawHex, isHexKey: true };
    } catch (cfgErr) {
        writeWarn(`Unable to read MCP config for encryption key: ${cfgErr.message}`);
    }
    return null;
}

function resolveEncryptionKey(writeWarn) {
    const envKey = normalizeKeyValue(process.env.DB_ENCRYPTION_KEY);
    if (envKey) return { key: envKey, isHexKey: false };
    const envHex = normalizeKeyValue(process.env.DB_ENCRYPTION_KEY_HEX);
    if (envHex) return { key: envHex, isHexKey: true };
    const cfgKey = resolveMcpConfigKey(writeWarn);
    if (cfgKey) return cfgKey;
    if (process.env.ADAMIC_SECRETS_ENV) {
        return parseSecretsEnvKey(process.env.ADAMIC_SECRETS_ENV, writeWarn);
    }
    return { key: null, isHexKey: false };
}

function cleanupEncryptedFiles(encryptedDbPath, isDefaultDbPath, log) {
    const { writeWarn, writeErr } = log;
    const files = [encryptedDbPath, `${encryptedDbPath}-shm`, `${encryptedDbPath}-wal`, `${encryptedDbPath}-journal`];
    let killed = false;
    for (const f of files) {
        if (!existsSync(f)) continue;
        try {
            rmSync(f, { force: true });
        } catch {
            if (isDefaultDbPath && !killed) {
                writeWarn(`Could not delete ${f} (may be locked). Attempting to kill db-mcp processes...`);
                killDbMcpProcesses(writeWarn);
                killed = true;
            }
            try {
                rmSync(f, { force: true });
            } catch (e2) {
                writeErr(`Failed to delete existing encrypted database file ${f} (it is STILL locked by your IDE/MCP server: ${e2.message}). Please stop the server and try again.`);
                process.exitCode = 1;
                return false;
            }
        }
    }
    return true;
}

function removePartialEncryptedArtifacts(encryptedDbPath, writeWarn) {
    const files = [encryptedDbPath, `${encryptedDbPath}-wal`, `${encryptedDbPath}-shm`, `${encryptedDbPath}-journal`];
    for (const artifact of files) {
        try {
            rmSync(artifact, { force: true });
        } catch (cleanupErr) {
            writeWarn(`Failed to clean up partial encrypted artifact ${artifact}: ${cleanupErr.message}`);
        }
    }
}

export async function createEncryptedCopy(dbPath, sqlFile, isDefaultDbPath, log) {
    const { writeSuccess, writeInfo, writeWarn, writeErr, c } = log;
    console.log(`\n${c.yellow}  Generating encrypted database copy...${c.reset}`);
    const encryptedDbPath = /\.db$/i.test(dbPath)
        ? dbPath.replace(/\.db$/i, '-encrypted.db')
        : `${dbPath}-encrypted.db`;
    if (!cleanupEncryptedFiles(encryptedDbPath, isDefaultDbPath, log)) return;

    const { key, isHexKey } = resolveEncryptionKey(writeWarn);
    if (!key) {
        writeInfo('Skipping encrypted database copy (no DB_ENCRYPTION_KEY found)');
        return;
    }

    let cipherDb;
    let encryptedSucceeded = false;
    try {
        assertNotSymlink(encryptedDbPath, 'encrypted database');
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
            cipherDb.pragma(`key = "${key.replace(/"/g, '""')}"`);
        }
        cipherDb.pragma('trusted_schema = OFF');
        cipherDb.exec(readFileSync(sqlFile, 'utf-8'));
        if (!runIntegrityAndFkChecks(cipherDb, log)) {
            throw new Error('Encrypted database failed integrity or foreign key checks');
        }
        const encCp = cipherDb.pragma('wal_checkpoint(TRUNCATE)');
        const encBusy = Array.isArray(encCp) && encCp[0] && typeof encCp[0].busy === 'number' ? encCp[0].busy : 1;
        if (encBusy !== 0) {
            throw new Error(`Encrypted DB WAL checkpoint remained busy (busy=${encBusy})`);
        }
        encryptedSucceeded = true;
        writeSuccess(`Created encrypted database copy at: ${encryptedDbPath}`);
    } catch (e) {
        writeErr(`Failed to encrypt copy: ${e.message}`);
        process.exitCode = 1;
    } finally {
        cipherDb?.close();
        if (!encryptedSucceeded) removePartialEncryptedArtifacts(encryptedDbPath, writeWarn);
    }
}
