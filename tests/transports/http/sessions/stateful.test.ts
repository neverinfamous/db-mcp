import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  verifySessionOwner,
  touchSession,
  setupStatefulEndpoints,
} from "../../../../src/transports/http/sessions/stateful.js";
import { evictExpiredSession } from "../../../../src/transports/http/sessions/stateful-helpers.js";
import type { HttpTransportState } from "../../../../src/transports/http/types.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";

vi.mock("@modelcontextprotocol/sdk/server/streamableHttp.js", () => {
  return {
    StreamableHTTPServerTransport: class MockTransport {
      sessionId: string | undefined;
      onclose: any;
      private options: any;
      constructor(options: any) {
        this.options = options;
      }
      handleRequest = vi.fn().mockImplementation(async () => {
        if (!this.sessionId) {
          this.sessionId = this.options.sessionIdGenerator();
        }
        if (this.options.onsessioninitialized) {
          this.options.onsessioninitialized(this.sessionId);
        }
      });
      close = vi.fn().mockImplementation(function(this: any) {
        if (this.onclose) this.onclose();
      });
    }
  };
});

describe("Stateful Sessions", () => {
  let mockState: HttpTransportState;

  beforeEach(() => {
    mockState = {
      app: {
        post: vi.fn(),
        get: vi.fn(),
        delete: vi.fn(),
      } as any,
      mcpServer: new Server({ name: "test", version: "1.0.0" }, { capabilities: {} }),
      transports: new Map(),
      
      sessionLastActivity: new Map(),
      sessionCreatedAt: new Map(),
      sessionOwners: new Map(),
      sessionLocks: new Map(),
      config: { port: 3000, oauth: { enabled: false } } as any,
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("verifySessionOwner", () => {
    it("should allow if owner is undefined (auth disabled)", () => {
      mockState.sessionOwners.set("sid", undefined);
      expect(verifySessionOwner(mockState, "sid", "user1")).toBe(true);
      expect(verifySessionOwner(mockState, "sid", undefined)).toBe(true);
    });

    it("should allow if reqAuthSub matches owner", () => {
      mockState.sessionOwners.set("sid", "user1");
      expect(verifySessionOwner(mockState, "sid", "user1")).toBe(true);
    });

    it("should deny if reqAuthSub does not match owner", () => {
      mockState.sessionOwners.set("sid", "user1");
      expect(verifySessionOwner(mockState, "sid", "user2")).toBe(false);
      expect(verifySessionOwner(mockState, "sid", undefined)).toBe(false);
    });
  });

  describe("touchSession", () => {
    it("should update sessionLastActivity", () => {
      const now = Date.now();
      touchSession(mockState, "sid");
      const activity = mockState.sessionLastActivity.get("sid");
      expect(activity).toBeDefined();
      expect(activity).toBeGreaterThanOrEqual(now);
    });
  });

  describe("setupStatefulEndpoints", () => {
    it("should throw if transport or server not initialized", () => {
      mockState.app = undefined as any;
      expect(() => setupStatefulEndpoints(mockState)).toThrow("Transport or server not initialized");
    });

    it("should register post, get, delete endpoints", () => {
      const timer = setupStatefulEndpoints(mockState);
      expect(mockState.app?.post).toHaveBeenCalledWith("/mcp", expect.any(Function));
      expect(mockState.app?.get).toHaveBeenCalledWith("/mcp", expect.any(Function));
      expect(mockState.app?.delete).toHaveBeenCalledWith("/mcp", expect.any(Function));
      clearInterval(timer);
    });

    it("should clear idle sessions on sweep", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
      const timer = setupStatefulEndpoints(mockState);
      try {
        const mockTransport = { close: vi.fn() } as any;
        mockState.transports.set("idle-sid", mockTransport);
        mockState.sessionLastActivity.set("idle-sid", Date.now() - 3600000); // 1 hour ago
        vi.advanceTimersByTime(300000); // 5 minutes

        expect(mockTransport.close).toHaveBeenCalled();
      } finally {
        clearInterval(timer);
        vi.useRealTimers();
      }
    });
  });

  describe("Express Routes", () => {
    let postHandler: any;
    let getHandler: any;
    let deleteHandler: any;
    let timer: NodeJS.Timeout;

    beforeEach(() => {
      timer = setupStatefulEndpoints(mockState);
      postHandler = (mockState.app?.post as any).mock.calls[0][1];
      getHandler = (mockState.app?.get as any).mock.calls[0][1];
      deleteHandler = (mockState.app?.delete as any).mock.calls[0][1];
    });

    afterEach(() => {
      clearInterval(timer);
    });

    const createMockRes = () => ({
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      send: vi.fn(),
      headersSent: false,
      on: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    });

    describe("POST /mcp", () => {
      it("should reject invalid session ID format", async () => {
        const req = { headers: { "mcp-session-id": "invalid" }, body: {} };
        const res = createMockRes();
        postHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
      });


      it("should reject missing session ID if not an initialize request", async () => {
        const req = { headers: {}, body: { method: "other" } };
        const res = createMockRes();
        postHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it("should reject unauthorized session ID owner", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        mockState.transports.set(sid, {} as any);
        mockState.sessionOwners.set(sid, "user1");
        const req = { headers: { "mcp-session-id": sid }, body: {}, auth: { sub: "user2" } };
        const res = createMockRes();
        postHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(403);
      });

      it("should reject absolute TTL expired", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        mockState.transports.set(sid, {} as any);
        mockState.sessionCreatedAt.set(sid, Date.now() - 25 * 3600000); // 25 hours
        const req = { headers: { "mcp-session-id": sid }, body: {} };
        const res = createMockRes();
        postHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(401);
      });

      it("should reject if max sessions reached", async () => {
        mockState.config.maxSessions = 1;
        mockState.transports.set("some-sid", {} as any);
        const req = { headers: {}, body: { method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } } } };
        const res = createMockRes();
        postHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(429);
      });

      it("should create new session successfully", async () => {
        const req = { headers: {}, body: { method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } } } };
        const res = createMockRes();
        vi.spyOn(mockState.mcpServer, "connect").mockResolvedValue(undefined);
        // The real Server instance has a 'server' property internally but might not have transport yet
        (mockState.mcpServer as any).server = { transport: undefined };
        
        await postHandler(req, res);

        await vi.waitFor(() => {
          expect(mockState.transports.size).toBe(1);
        });
        const newSid = Array.from(mockState.transports.keys())[0];
        expect(newSid).toBeDefined();
        
        // Also simulate transport close to cover onclose
        const transport = mockState.transports.get(newSid) as any;
        if (transport && transport.onclose) {
          transport.onclose();
        }
        expect(mockState.transports.size).toBe(0);
      });

      it("should isolate McpServer instances per session when serverFactory is provided", async () => {
        const sessionServer1 = {
          connect: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
        } as unknown as Server;
        const sessionServer2 = {
          connect: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
        } as unknown as Server;
        const serverFactory = vi
          .fn()
          .mockReturnValueOnce(sessionServer1 as any)
          .mockReturnValueOnce(sessionServer2 as any);

        mockState.sessionServers = new Map();
        mockState.config.serverFactory = serverFactory;

        const initReq = {
          headers: {},
          body: {
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          },
        };

        await postHandler(initReq, createMockRes());
        await postHandler(initReq, createMockRes());
        await vi.waitFor(() => {
          expect(mockState.transports.size).toBe(2);
        });

        expect(serverFactory).toHaveBeenCalledTimes(2);
        expect(sessionServer1.connect).toHaveBeenCalledTimes(1);
        expect(sessionServer2.connect).toHaveBeenCalledTimes(1);
        expect(sessionServer1.close).not.toHaveBeenCalled();
        expect(mockState.transports.size).toBe(2);
        expect(mockState.sessionServers.size).toBe(2);
      });

      it("should close isolated sessionServer if initialize fails before onsessioninitialized", async () => {
        const failingServer = {
          connect: vi.fn().mockRejectedValue(new Error("connect failed")),
          close: vi.fn().mockResolvedValue(undefined),
        } as unknown as Server;
        mockState.sessionServers = new Map();
        mockState.config.serverFactory = vi.fn().mockReturnValue(failingServer as any);

        const initReq = {
          headers: {},
          body: {
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          },
        };

        await postHandler(initReq, createMockRes());
        expect(failingServer.close).toHaveBeenCalledTimes(1);
        expect(mockState.transports.size).toBe(0);
        expect(mockState.sessionServers.size).toBe(0);
      });

      it("enforces maxSessions atomically across concurrent initialize requests", async () => {
        mockState.config.maxSessions = 1;
        let resolveConnect!: () => void;
        const slowServer1 = {
          connect: vi.fn(
            () =>
              new Promise<void>((resolve) => {
                resolveConnect = resolve;
              }),
          ),
          close: vi.fn().mockResolvedValue(undefined),
        } as unknown as Server;
        const server2 = {
          connect: vi.fn().mockResolvedValue(undefined),
          close: vi.fn().mockResolvedValue(undefined),
        } as unknown as Server;
        mockState.sessionServers = new Map();
        mockState.config.serverFactory = vi
          .fn()
          .mockReturnValueOnce(slowServer1 as any)
          .mockReturnValueOnce(server2 as any);

        const initReq = {
          headers: {},
          body: {
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            },
          },
        };

        const res1 = createMockRes();
        const res2 = createMockRes();
        const p1 = postHandler(initReq, res1);
        const p2 = postHandler(initReq, res2);
        await p2;

        expect(res2.status).toHaveBeenCalledWith(429);
        expect(server2.connect).not.toHaveBeenCalled();

        resolveConnect();
        await p1;
        expect(mockState.transports.size).toBe(1);
      });
    });

    describe("GET /mcp", () => {
      it("should reject missing/invalid session ID", () => {
        const req = { headers: {} };
        const res = createMockRes();
        getHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it("should reject unknown session ID", () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        getHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it("should handle valid GET request", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const mockTransport = { handleRequest: vi.fn() } as any;
        mockState.transports.set(sid, mockTransport);
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        getHandler(req, res);
        expect(mockTransport.handleRequest).toHaveBeenCalled();
      });

      it("should return 500 JSON-RPC error when GET handleRequest rejects before headersSent", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const mockTransport = {
          handleRequest: vi.fn().mockRejectedValue(new Error("stream boom")),
        } as any;
        mockState.transports.set(sid, mockTransport);
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        getHandler(req, res);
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

      it("evicts session expired past SESSION_ABSOLUTE_TTL_MS on GET /mcp", () => {
        const sid = "00000000-0000-4000-8000-000000000099";
        const closeMock = vi.fn();
        mockState.transports.set(sid, { handleRequest: vi.fn(), close: closeMock } as any);
        mockState.sessionOwners.set(sid, "user1");
        mockState.sessionCreatedAt.set(sid, Date.now() - 25 * 60 * 60 * 1000);
        mockState.sessionLastActivity.set(sid, Date.now());
        const req = { headers: { "mcp-session-id": sid }, auth: { sub: "user1" } };
        const res = createMockRes();
        getHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(closeMock).toHaveBeenCalled();
        expect(mockState.transports.has(sid)).toBe(false);
        expect(mockState.sessionOwners.has(sid)).toBe(false);
        expect(mockState.sessionCreatedAt.has(sid)).toBe(false);
      });
    });

    describe("DELETE /mcp", () => {
      it("should reject unknown session ID", () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        deleteHandler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it("should handle valid DELETE request", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const mockTransport = { handleRequest: vi.fn() } as any;
        mockState.transports.set(sid, mockTransport);
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        deleteHandler(req, res);
        expect(mockTransport.handleRequest).toHaveBeenCalled();
      });

      it("should return 500 JSON-RPC error when DELETE handleRequest rejects before headersSent", async () => {
        const sid = "00000000-0000-4000-8000-000000000000";
        const mockTransport = {
          handleRequest: vi.fn().mockRejectedValue(new Error("delete boom")),
        } as any;
        mockState.transports.set(sid, mockTransport);
        const req = { headers: { "mcp-session-id": sid } };
        const res = createMockRes();
        deleteHandler(req, res);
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
  });

  describe("evictExpiredSession", () => {
    it("closes isolated sessionServer even when transport is missing or does not invoke onclose", () => {
      const sid1 = "00000000-0000-4000-8000-000000000101";
      const sid2 = "00000000-0000-4000-8000-000000000102";
      const sessionServer1 = {
        close: vi.fn().mockResolvedValue(undefined),
      } as unknown as Server;
      const sessionServer2 = {
        close: vi.fn().mockResolvedValue(undefined),
      } as unknown as Server;
      const silentTransport = { close: vi.fn() } as any;

      mockState.sessionServers = new Map([
        [sid1, sessionServer1],
        [sid2, sessionServer2],
      ]);
      mockState.transports.set(sid2, silentTransport);

      evictExpiredSession(mockState, sid1, undefined);
      evictExpiredSession(mockState, sid2, silentTransport);

      expect(sessionServer1.close).toHaveBeenCalledTimes(1);
      expect(sessionServer2.close).toHaveBeenCalledTimes(1);
      expect(silentTransport.close).toHaveBeenCalledTimes(1);
      expect(mockState.sessionServers.size).toBe(0);
      expect(mockState.transports.size).toBe(0);
    });

    it("unsubscribes shared-server subscriptions even if transport.close does not fire onclose synchronously", () => {
      const sid = "00000000-0000-4000-8000-000000000103";
      const unsubscribeSession = vi.fn();
      (mockState.mcpServer as unknown as { subscriptionManager: { unsubscribeSession: typeof unsubscribeSession } }).subscriptionManager = {
        unsubscribeSession,
      };
      const silentTransport = { close: vi.fn() } as any;
      mockState.transports.set(sid, silentTransport);

      evictExpiredSession(mockState, sid, silentTransport);

      expect(unsubscribeSession).toHaveBeenCalledWith(sid);
      expect(mockState.transports.size).toBe(0);
    });
  });
});
