import { describe, it, expect, vi, afterEach } from "vitest";
import { setupStatelessEndpoints } from "../../../../src/transports/http/sessions/stateless.js";
import type { HttpTransportState } from "../../../../src/transports/http/types.js";

describe("Stateless Sessions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should return 500 JSON-RPC error when POST handleRequest rejects before headersSent", async () => {
    let postHandler: ((req: unknown, res: unknown) => void) | undefined;
    const mockState = {
      app: {
        post: vi.fn((_path: string, handler: (req: unknown, res: unknown) => void) => {
          postHandler = handler;
        }),
        get: vi.fn(),
        delete: vi.fn(),
      },
      mcpServer: {
        connect: vi.fn().mockResolvedValue(undefined),
      },
      transports: new Map(),
      sessionLastActivity: new Map(),
      sessionCreatedAt: new Map(),
      sessionOwners: new Map(),
      sessionLocks: new Map(),
      config: { port: 3000, oauth: { enabled: false } },
    } as unknown as HttpTransportState;

    await setupStatelessEndpoints(mockState);
    expect(postHandler).toBeDefined();
    expect(mockState.statelessTransport).toBeDefined();

    vi.spyOn(
      mockState.statelessTransport as { handleRequest: (...args: unknown[]) => Promise<void> },
      "handleRequest",
    ).mockRejectedValueOnce(new Error("stateless boom"));

    const res = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    postHandler?.({ headers: {}, body: {} }, res);
    await new Promise((r) => queueMicrotask(r));
    await new Promise((r) => queueMicrotask(r));

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        error: expect.objectContaining({ code: -32603 }),
      }),
    );
  });
});
