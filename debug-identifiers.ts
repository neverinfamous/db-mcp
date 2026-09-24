import { validateIdentifier, quoteIdentifier, sanitizeIdentifier } from "./src/utils/identifiers.js";

console.log("Testing quoteIdentifier:");
try {
  console.log(quoteIdentifier("has space"));
} catch (e) {
  console.error("quoteIdentifier threw:", e.message);
}

console.log("\nTesting sanitizeIdentifier:");
try {
  console.log(sanitizeIdentifier("has space"));
} catch (e) {
  console.error("sanitizeIdentifier threw:", e.message);
}

console.log("\nTesting validateIdentifier:");
try {
  validateIdentifier("has space");
} catch (e) {
  console.error("validateIdentifier threw:", e.message);
}
