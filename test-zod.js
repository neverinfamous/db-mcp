const { z } = require("zod");
const schema = z.preprocess((val) => {
  throw new Error("My custom error");
}, z.array(z.number()));
try {
  schema.parse("test");
  console.log("Success");
} catch(e) {
  console.log("Error:", e.message);
}
