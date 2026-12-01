import type ivm from "isolated-vm";
import { DEFAULT_POOL_OPTIONS, DEFAULT_SANDBOX_OPTIONS } from "./types.js";
import type { SandboxOptions, PoolOptions, SandboxResult, ApiBindings } from "./types.js";
import { InternalError } from "../utils/errors/classes.js";
import {
  CodeModeSandbox,
  validateAndTransformSandboxCode,
  validateGroupNames,
} from "./sandbox.js";
import {
  getPendingIsolateDisposalCount,
  prewarmIsolatedVmSlot,
} from "./sandbox-ivm.js";
import {
  disposePrewarmedIsolate,
  type PrewarmedIsolate,
} from "./sandbox-ivm-prewarm.js";

export class SandboxPool {
    private readonly options: Required<PoolOptions>;
    private readonly sandboxOptions: Required<SandboxOptions>;
    private inUseCount = 0;
    private readonly idlePool: CodeModeSandbox[] = [];
    private prewarmed: PrewarmedIsolate | null = null;
    private prewarmTimer: ReturnType<typeof setImmediate> | null = null;
    private disposed = false;
    private static ivmPromise: Promise<typeof ivm | null> | null = null;
    private static cachedIvmLib: typeof ivm | null = null;

    constructor(poolOptions?: PoolOptions, sandboxOptions?: SandboxOptions) {
        this.options = { ...DEFAULT_POOL_OPTIONS, ...poolOptions };
        this.sandboxOptions = { ...DEFAULT_SANDBOX_OPTIONS, ...sandboxOptions };
    }

    static getIvmLib(): typeof ivm {
        if (!SandboxPool.cachedIvmLib) {
          throw new InternalError(
            "ivmLib not initialized",
            "IVMLIB_NOT_INITIALIZED",
          );
        }

        return SandboxPool.cachedIvmLib;
    }

    static async initialize(): Promise<void> {
        SandboxPool.ivmPromise ??= import("isolated-vm")
        .then((m) => m.default)
        .catch(() => null);
        const lib = await SandboxPool.ivmPromise;
        if (lib !== null) {
          SandboxPool.cachedIvmLib = lib;
        } else {
          SandboxPool.ivmPromise = null;
        }
    }

    async initialize(): Promise<void> {
        await SandboxPool.initialize();
        if (!this.disposed && this.options.minInstances > 0) {
          this.ensurePrewarmed();
        }
    }

    private ensurePrewarmed(): void {
        if (
          this.disposed ||
          this.prewarmed !== null ||
          SandboxPool.cachedIvmLib === null ||
          this.options.minInstances <= 0
        ) {
          return;
        }
        try {
          this.prewarmed = prewarmIsolatedVmSlot(
            SandboxPool.cachedIvmLib,
            this.sandboxOptions.memoryLimitMb,
          );
        } catch {
          // Prewarm failure is non-fatal; execution falls back to on-demand creation
        }
    }

    private schedulePrewarm(): void {
        if (
          this.disposed ||
          this.prewarmed !== null ||
          this.prewarmTimer !== null ||
          this.options.minInstances <= 0 ||
          SandboxPool.cachedIvmLib === null
        ) {
          return;
        }
        this.prewarmTimer = setImmediate(() => {
          this.prewarmTimer = null;
          this.ensurePrewarmed();
        });
        if (typeof this.prewarmTimer.unref === "function") {
          this.prewarmTimer.unref();
        }
    }

    private takePrewarmed(): PrewarmedIsolate | undefined {
        const slot = this.prewarmed;
        if (slot === null) return undefined;
        this.prewarmed = null;
        if (slot.memoryLimitMb !== this.sandboxOptions.memoryLimitMb) {
          disposePrewarmedIsolate(slot);
          return undefined;
        }
        return slot;
    }

    async execute(code: string, apiBindings: ApiBindings, timeoutMs?: number): Promise<SandboxResult> {
        const groupError = validateGroupNames(apiBindings);
        if (groupError !== undefined) {
          return {
            success: false,
            error: groupError,
            metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
          };
        }

        const validation = validateAndTransformSandboxCode(code);
        if (validation.error !== undefined || validation.transformedCode === undefined) {
          return {
            success: false,
            error: validation.error ?? "Code validation failed",
            metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
          };
        }

        if (!SandboxPool.cachedIvmLib) {
          await SandboxPool.initialize();
        }

        const pendingDisposals = getPendingIsolateDisposalCount();
        if (this.inUseCount + pendingDisposals >= this.options.maxInstances) {
          throw new InternalError(
            `Sandbox pool exhausted (max ${this.options.maxInstances})`,
            "POOL_EXHAUSTED",
          );
        }

        this.inUseCount++;
        let sandbox = this.idlePool.pop();
        if (sandbox === undefined) {
          sandbox = CodeModeSandbox.create(this.sandboxOptions);
        } else {
          sandbox.clearConsoleOutput();
        }
        const prewarmed = this.takePrewarmed();

        try {
          return await sandbox.execute(
            validation.transformedCode,
            apiBindings,
            timeoutMs,
            prewarmed,
            true,
          );
        } finally {
          this.inUseCount--;
          sandbox.clearConsoleOutput();
          if (this.idlePool.length < this.options.minInstances && sandbox.isHealthy()) {
            this.idlePool.push(sandbox);
          } else {
            sandbox.dispose();
          }
          if (!this.disposed && this.options.minInstances > 0) {
            this.schedulePrewarm();
          }
        }
    }

    cleanup(): void {
        if (this.prewarmTimer !== null) {
          clearImmediate(this.prewarmTimer);
          this.prewarmTimer = null;
        }
        if (this.prewarmed !== null) {
          disposePrewarmedIsolate(this.prewarmed);
          this.prewarmed = null;
        }
        for (const sandbox of this.idlePool) {
          sandbox.dispose();
        }

        this.idlePool.length = 0;
    }

    getStats(): { available: number; inUse: number; max: number; idle: number } {
        const activeCount = this.inUseCount + getPendingIsolateDisposalCount();
        return {
          available: Math.max(0, this.options.maxInstances - activeCount),
          inUse: activeCount,
          max: this.options.maxInstances,
          idle: this.idlePool.length,
        };
    }

    dispose(): void {
        this.disposed = true;
        this.cleanup();
    }
}
