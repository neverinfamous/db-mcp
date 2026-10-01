import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

const schema = z.object({
  table: z.string().optional(),
  tableName: z.string().optional()
}).transform((val) => {
  const t = val.table || val.tableName;
  if (!t) throw new z.ZodError([{ code: z.ZodIssueCode.custom, path: ["table"], message: "Table name cannot be empty" }]);
  return { ...val, table: t };
});

console.log(JSON.stringify(zodToJsonSchema(schema), null, 2));

type SchemaType = z.infer<typeof schema>;
const testObj: SchemaType = { table: "test" };
console.log(testObj.table.toUpperCase());
