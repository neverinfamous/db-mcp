import { describe, it, expect } from "vitest";
import { z } from "zod";
import { defineTool } from "../../src/adapters/registration/define-tool.js";
import { formatHandlerError } from "../../src/utils/errors/index.js";
import { ErrorResponseFields } from "../../src/utils/errors/error-response-fields.js";
import type { RequestContext } from "../../src/types/index.js";

const SampleInputSchema = z.object({
  id: z.string().optional(),
});

const SampleOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number(),
    label: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

const dummyContext: RequestContext = {
  timestamp: new Date(),
  requestId: "req-test-1",
};

describe("defineTool", () => {
  it("preserves ToolDefinition fields and passes through handler results", async () => {
    const tool = defineTool({
      name: "sqlite_sample_metric",
      description: "Sample typed tool",
      group: "monitoring",
      inputSchema: SampleInputSchema,
      outputSchema: SampleOutputSchema,
      requiredScopes: ["read"],
      handler: async (params: unknown) => {
        if (params === "fail") {
          return formatHandlerError(new Error("boom"));
        }
        return {
          success: true,
          count: 3,
        };
      },
    });

    expect(tool.name).toBe("sqlite_sample_metric");
    expect(tool.group).toBe("monitoring");
    expect(tool.outputSchema).toBe(SampleOutputSchema);

    const ok = await tool.handler({}, dummyContext);
    expect(ok).toEqual({ success: true, count: 3 });

    const err = await tool.handler("fail", dummyContext);
    expect(err).toMatchObject({ success: false, error: "boom" });
  });

  it("enforces outputSchema at compile time while rejecting missing required fields", () => {
    const badTool = defineTool({
      name: "sqlite_bad_metric",
      description: "Compile-time rejection check",
      group: "monitoring",
      outputSchema: SampleOutputSchema,
      // @ts-expect-error Missing required `count: number` field from SampleOutputSchema
      handler: async () => ({
        success: true,
      }),
    });

    expect(badTool.name).toBe("sqlite_bad_metric");
  });
});
