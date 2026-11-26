import { describe, it, expect, vi, afterEach } from "vitest";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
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

    vi.spyOn(
      StreamableHTTPServerTransport.prototype,
      "handleRequest",
    ).mockRejectedValueOnce(new Error("stateless boom"));

    await setupStatelessEndpoints(mockState);
    expect(postHandler).toBeDefined();

    const res = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    postHandler?.({ headers: {}, body: {} }, res);
    await vi.waitFor(() => {
      expect(res.status).toHaveBeenCalledWith(500);
    });

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        error: expect.objectContaining({ code: -32603 }),
      }),
    );
  });

  it("should create and close an isolated per-request server/transport when serverFactory is provided", async () => {
    let postHandler: ((req: unknown, res: unknown) => void) | undefined;
    const reqServer = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const mockState = {
      app: {
        post: vi.fn((_path: string, handler: (req: unknown, res: unknown) => void) => {
          postHandler = handler;
        }),
        get: vi.fn(),
        delete: vi.fn(),
      },
      mcpServer: { connect: vi.fn() },
      transports: new Map(),
      sessionLastActivity: new Map(),
      sessionCreatedAt: new Map(),
      sessionOwners: new Map(),
      sessionLocks: new Map(),
      config: {
        port: 3000,
        oauth: { enabled: false },
        serverFactory: vi.fn(() => reqServer),
      },
    } as unknown as HttpTransportState;

    const handleSpy = vi
      .spyOn(StreamableHTTPServerTransport.prototype, "handleRequest")
      .mockResolvedValue(undefined);
    const closeSpy = vi
      .spyOn(StreamableHTTPServerTransport.prototype, "close")
      .mockResolvedValue(undefined);

    await setupStatelessEndpoints(mockState);
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn() };
    postHandler?.({ headers: {}, body: {} }, res);
    postHandler?.({ headers: {}, body: {} }, res);

    await vi.waitFor(() => {
      expect(reqServer.close).toHaveBeenCalledTimes(2);
    });
    expect(handleSpy).toHaveBeenCalledTimes(2);
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });
});
