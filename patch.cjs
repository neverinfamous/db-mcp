const fs = require('fs');

function patchFile(file, isCrud) {
  let content = fs.readFileSync(file, 'utf8');

  const oldBlockCrud = `        if (input.expectedVersion === undefined) {
          try {
            const sqlCheck = \`SELECT m.name as tableName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name = ? AND lower(p.name) = '_version' LIMIT 1\`;
            const versionCheck = await adapter.executeReadQuery(sqlCheck, [input.table]);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return formatHandlerError(
                new ConflictError(
                  \`expectedVersion is required when updating versioned table '\${tableName}'\`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  }
                )
              );
            }
          } catch {
            // ignore
          }
        } else {
          whereSql = whereSql ? \`(\${whereSql}) AND _version = ?\` : \`_version = ?\`;
          whereParams.push(input.expectedVersion);
        }`;

  const newBlockCrud = `        if (input.expectedVersion === undefined) {
          try {
            const sqlCheck = \`SELECT m.name as tableName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name = ? AND lower(p.name) = '_version' LIMIT 1\`;
            const versionCheck = await adapter.executeReadQuery(sqlCheck, [input.table]);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return formatHandlerError(
                new ConflictError(
                  \`expectedVersion is required when updating versioned table '\${tableName}'\`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  }
                )
              );
            }
          } catch {
            // ignore
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              \`expectedVersion was provided, but table '\${input.table}' is not versioned (missing _version column)\`,
              "VALIDATION_ERROR",
              { suggestion: "Remove expectedVersion from your request, or add a _version column to the table." }
            );
          }
          whereSql = whereSql ? \`(\${whereSql}) AND _version = ?\` : \`_version = ?\`;
          whereParams.push(input.expectedVersion);
        }`;

  const oldBlockWrite = `        if (input.expectedVersion === undefined) {
          try {
            await validateColumnExists(adapter, input.table, "_version");
            return formatHandlerError(
              new ConflictError(
                \`expectedVersion is required when updating versioned table '\${input.table}'\`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                }
              )
            );
          } catch {
            // ignore if _version does not exist
          }
        } else {
          whereSql = whereSql ? \`(\${whereSql}) AND _version = ?\` : \`_version = ?\`;
          whereParams.push(input.expectedVersion);
        }`;

  const newBlockWrite = `        if (input.expectedVersion === undefined) {
          try {
            await validateColumnExists(adapter, input.table, "_version");
            return formatHandlerError(
              new ConflictError(
                \`expectedVersion is required when updating versioned table '\${input.table}'\`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                }
              )
            );
          } catch {
            // ignore if _version does not exist
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              \`expectedVersion was provided, but table '\${input.table}' is not versioned (missing _version column)\`,
              "VALIDATION_ERROR",
              { suggestion: "Remove expectedVersion from your request, or add a _version column to the table." }
            );
          }
          whereSql = whereSql ? \`(\${whereSql}) AND _version = ?\` : \`_version = ?\`;
          whereParams.push(input.expectedVersion);
        }`;

  if (isCrud) {
    let oldContent = content;
    content = content.replaceAll(oldBlockCrud, newBlockCrud);
    if (content === oldContent) console.log('No change in ' + file);
  } else {
    let oldContent = content;
    content = content.replaceAll(oldBlockWrite, newBlockWrite);
    if (content === oldContent) console.log('No change in ' + file);
  }

  fs.writeFileSync(file, content);
}

patchFile('src/adapters/sqlite/tools/json-operations/crud.ts', true);
patchFile('src/adapters/sqlite/tools/json-helpers/write.ts', false);
