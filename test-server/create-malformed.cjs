let csv = "id,value\n";
for (let i = 1; i <= 200; i++) {
  csv += `${i},good\n`;
}
csv += "\x00\x01\x02\n"; // malformed row
require("fs").writeFileSync("C:/Users/chris/Desktop/db-mcp/test-server/malformed.csv", csv);
