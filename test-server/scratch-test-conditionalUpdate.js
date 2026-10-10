const result1 = await sqlite.core.enableVersioning({ table: "test_users" });
console.log("Enable:", result1);

const rows = await sqlite.core.readQuery({ query: "SELECT id, _version FROM test_users LIMIT 1" });
const id = rows.rows[0].id;
const ver = rows.rows[0]._version;
console.log("Read:", id, ver);

const result2 = await sqlite.core.conditionalUpdate({
  table: "test_users",
  data: { status: "active" },
  conditions: [{ column: "id", operator: "=", value: id }],
  expectedVersion: ver
});
console.log("Update1:", result2);

const result3 = await sqlite.core.conditionalUpdate({
  table: "test_users",
  data: { status: "inactive" },
  conditions: [{ column: "id", operator: "=", value: id }],
  expectedVersion: ver
});
console.log("Update2 (conflict):", result3);

return { result1, result2, result3 };
