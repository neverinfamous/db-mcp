import { existsSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';
import Database from 'better-sqlite3';

export function killDbMcpProcesses(writeWarn) {
    try {
        if (process.platform === 'win32') {
            const output = execSync(
                'powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \'Name=\'\'node.exe\'\'\' | Select-Object CommandLine, ProcessId | ConvertTo-Csv -NoTypeInformation"',
                { encoding: 'utf-8', windowsHide: true },
            );
            if (output && output.trim()) {
                const lines = output.trim().split('\n');
                let killed = 0;
                for (let i = 1; i < lines.length; i++) {
                    const line = lines[i];
                    const lowerLine = line.toLowerCase();
                    if (
                        lowerLine.includes('db-mcp/dist/cli.js') ||
                        lowerLine.includes('db-mcp\\\\dist\\\\cli.js') ||
                        lowerLine.includes('db-mcp\\dist\\cli.js')
                    ) {
                        const match = line.match(/"(\d+)"\r?$/);
                        if (match) {
                            const pid = match[1];
                            if (pid && !isNaN(parseInt(pid, 10))) {
                                try {
                                    execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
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
        } else {
            writeWarn('Automatic db-mcp process termination is only supported on Windows; stop any running db-mcp server manually.');
        }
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

export function verifyDatabase(dbPath, totalSteps, log) {
    const { writeStep, writeSuccess, writeInfo, writeWarn, writeErr, c } = log;
    writeStep(3, totalSteps, 'Verifying database...');

    let db;
    try {
        db = new Database(dbPath);
        db.pragma('trusted_schema = OFF');
        const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all();
        const existingObjects = new Set(rows.map((r) => r.name));

        console.log(`\n${c.yellow}  Table verification:${c.reset}`);
        let allPassed = true;

        for (const [name, expected] of Object.entries(EXPECTED_TABLES)) {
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
            writeSuccess('All tables verified successfully');
        } else {
            writeErr('Some tables have unexpected row counts');
            process.exitCode = 1;
        }

        // Artifact check
        console.log(`\n${c.yellow}  Artifact check:${c.reset}`);
        const allTables = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all();

        const temporaryTables = [];
        const unexpectedTables = [];

        for (const t of allTables) {
            const isExpected = Object.hasOwn(EXPECTED_TABLES, t.name) || KNOWN_SYSTEM_TABLES.includes(t.name);
            if (!isExpected) {
                if (
                    t.name.startsWith('stress_') ||
                    t.name.startsWith('idx_stress_') ||
                    t.name.startsWith('temp_') ||
                    t.name.startsWith('idx_temp_')
                ) {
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
                    const prefix = isUnexpected ? '[dropping]' : '[cleaning temp]';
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
                    const prefix = isUnexpected ? '[dropping shadow]' : '[cleaning temp shadow]';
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

            if (unexpectedTables.length > 0) writeSuccess('Cleaned up stale test artifacts');
            else writeSuccess('Cleaned up temporary test tables');
        } else {
            writeSuccess('No stale test artifacts found');
        }

        console.log(`\n${c.yellow}  Integrity & foreign key checks...${c.reset}`);
        const ic = db.pragma('integrity_check');
        const icOk = Array.isArray(ic) && ic.length === 1 && ic[0]?.integrity_check === 'ok';
        if (!icOk) {
            writeErr(`PRAGMA integrity_check failed: ${JSON.stringify(ic)}`);
            process.exitCode = 1;
        } else {
            writeSuccess('PRAGMA integrity_check passed (ok)');
        }
        const fkc = db.pragma('foreign_key_check');
        if (Array.isArray(fkc) && fkc.length > 0) {
            writeErr(`PRAGMA foreign_key_check found ${fkc.length} violation(s): ${JSON.stringify(fkc)}`);
            process.exitCode = 1;
        } else {
            writeSuccess('PRAGMA foreign_key_check passed (0 violations)');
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

export async function createEncryptedCopy(dbPath, sqlFile, isDefaultDbPath, log) {
    const { writeSuccess, writeInfo, writeWarn, writeErr, c } = log;
    console.log(`\n${c.yellow}  Generating encrypted database copy...${c.reset}`);
    const encryptedDbPath = /\.db$/i.test(dbPath)
        ? dbPath.replace(/\.db$/i, '-encrypted.db')
        : `${dbPath}-encrypted.db`;

    // Clean up old encrypted db
    const encryptFilesToDelete = [
        encryptedDbPath,
        `${encryptedDbPath}-shm`,
        `${encryptedDbPath}-wal`,
        `${encryptedDbPath}-journal`,
    ];
    let killedForEncryptedLock = false;
    let encryptedCleanupFailed = false;
    for (const f of encryptFilesToDelete) {
        if (existsSync(f)) {
            try {
                rmSync(f, { force: true });
            } catch (e) {
                if (isDefaultDbPath && !killedForEncryptedLock) {
                    writeWarn(`Could not delete ${f} (may be locked). Attempting to kill db-mcp processes...`);
                    killDbMcpProcesses(writeWarn);
                    killedForEncryptedLock = true;
                }
                try {
                    rmSync(f, { force: true });
                } catch (e2) {
                    writeErr(
                        `Failed to delete existing encrypted database file ${f} (it is STILL locked by your IDE/MCP server: ${e2.message}). Please stop the server and try again.`,
                    );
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
                    if (rawVal !== "x''" && rawVal !== "''" && rawVal !== '') {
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
        writeInfo('Skipping encrypted database copy (no DB_ENCRYPTION_KEY found)');
    } else {
        let cipherDb;
        let encryptedSucceeded = false;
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
            if (!encryptedSucceeded) {
                for (const artifact of [
                    encryptedDbPath,
                    `${encryptedDbPath}-wal`,
                    `${encryptedDbPath}-shm`,
                    `${encryptedDbPath}-journal`,
                ]) {
                    try {
                        rmSync(artifact, { force: true });
                    } catch (cleanupErr) {
                        writeWarn(`Failed to clean up partial encrypted artifact ${artifact}: ${cleanupErr.message}`);
                    }
                }
            }
        }
    }
}
