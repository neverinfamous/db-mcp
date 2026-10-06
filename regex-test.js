const escapedTable = "u";
const r1 = new RegExp(`\\\\b([a-zA-Z0-9_]+)\\\\s+(?:AS\\\\s+)?${escapedTable}\\\\b`, "gi");
console.log(r1.toString());
console.log(r1.exec('test_users AS u'));

const r2 = new RegExp(`\\b([a-zA-Z0-9_]+)\\s+(?:AS\\s+)?${escapedTable}\\b`, "gi");
console.log(r2.toString());
console.log(r2.exec('test_users AS u'));
