import { z } from "zod"; import { zodToJsonSchema } from "zod-to-json-schema";
console.log(JSON.stringify(zodToJsonSchema(z.object({ table: z.string().min(1).default("") })), null, 2));