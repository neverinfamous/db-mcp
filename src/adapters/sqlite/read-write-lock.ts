import { ConnectionError } from "../../utils/errors/index.js";

export interface ReadWriteLockStats {
  activeReaders: number;
  isWriting: boolean;
  waitingReaders: number;
  waitingWriters: number;
}

export interface ReadWriteLockOptions {
  /** Maximum number of concurrent readers (default: 10) */
  maxConcurrentReaders?: number;
}

interface LockRequest {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
}

export class ReadWriteLock {
  private activeReaders = 0;
  private isWriting = false;
  
  private readWaiters: LockRequest[] = [];
  private readHead = 0;
  
  private writeWaiters: LockRequest[] = [];
  private writeHead = 0;
  
  private readonly maxConcurrentReaders: number;
  private consecutiveWriters = 0;
  private disposed = false;
  private generation = 0;
  private readonly MAX_CONSECUTIVE_WRITERS = 5;

  constructor(options?: ReadWriteLockOptions) {
    const maxReaders = options?.maxConcurrentReaders ?? 10;
    if (!Number.isSafeInteger(maxReaders) || maxReaders < 1) {
      throw new Error(
        `Invalid maxConcurrentReaders: ${String(maxReaders)} (must be a positive integer)`,
      );
    }
    this.maxConcurrentReaders = maxReaders;
  }

  /**
   * Acquire a read lock.
   * Multiple readers can acquire the lock simultaneously up to maxConcurrentReaders.
   * If a writer is currently active OR there are writers waiting (fairness),
   * the read request is queued.
   */
  async acquireRead(): Promise<() => void> {
    if (this.disposed) {
      throw new ConnectionError(
        "Database connection shutting down",
        "CONNECTION_CLOSED",
      );
    }
    return new Promise<() => void>((resolve, reject) => {
      const grantRead = (): void => {
        if (this.disposed) {
          reject(
            new ConnectionError(
              "Database connection shutting down",
              "CONNECTION_CLOSED",
            ),
          );
          return;
        }
        const gen = this.generation;
        this.activeReaders++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.releaseRead(gen);
        });
      };

      // Fairness: If writers are waiting and we haven't hit the consecutive writers limit, queue the reader.
      const writersWaiting = this.writeWaiters.length - this.writeHead > 0;
      if (
        this.isWriting ||
        (writersWaiting && this.consecutiveWriters < this.MAX_CONSECUTIVE_WRITERS) ||
        this.activeReaders >= this.maxConcurrentReaders
      ) {
        this.readWaiters.push({ resolve: grantRead, reject });
      } else {
        grantRead();
      }
    });
  }

  /**
   * Acquire a write lock.
   * Writers have exclusive access.
   * If there are active readers or an active writer, the write request is queued.
   */
  async acquireWrite(): Promise<() => void> {
    if (this.disposed) {
      throw new ConnectionError(
        "Database connection shutting down",
        "CONNECTION_CLOSED",
      );
    }
    return new Promise<() => void>((resolve, reject) => {
      const grantWrite = (): void => {
        if (this.disposed) {
          reject(
            new ConnectionError(
              "Database connection shutting down",
              "CONNECTION_CLOSED",
            ),
          );
          return;
        }
        const gen = this.generation;
        this.isWriting = true;
        this.consecutiveWriters++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.releaseWrite(gen);
        });
      };

      if (this.isWriting || this.activeReaders > 0) {
        this.writeWaiters.push({ resolve: grantWrite, reject });
      } else {
        grantWrite();
      }
    });
  }

  private releaseRead(gen: number): void {
    if (this.disposed || gen !== this.generation) return;
    if (this.activeReaders > 0) {
      this.activeReaders--;
    }
    this.processQueues();
  }

  private releaseWrite(gen: number): void {
    if (this.disposed || gen !== this.generation) return;
    this.isWriting = false;
    this.processQueues();
  }

  private popReader(): LockRequest | undefined {
    if (this.readHead >= this.readWaiters.length) return undefined;
    const req = this.readWaiters[this.readHead++];
    if (this.readHead > 100) {
      this.readWaiters = this.readWaiters.slice(this.readHead);
      this.readHead = 0;
    }
    return req;
  }

  private popWriter(): LockRequest | undefined {
    if (this.writeHead >= this.writeWaiters.length) return undefined;
    const req = this.writeWaiters[this.writeHead++];
    if (this.writeHead > 100) {
      this.writeWaiters = this.writeWaiters.slice(this.writeHead);
      this.writeHead = 0;
    }
    return req;
  }

  private processQueues(): void {
    const writersWaiting = this.writeWaiters.length - this.writeHead > 0;
    const readersWaiting = this.readWaiters.length - this.readHead > 0;

    // Reset consecutive writers only when no writers remain waiting
    if (!writersWaiting) {
      this.consecutiveWriters = 0;
    }

    // Writers have priority if they are waiting, no readers are active, and fairness allows it
    if (
      writersWaiting &&
      this.activeReaders === 0 &&
      !this.isWriting &&
      (!readersWaiting || this.consecutiveWriters < this.MAX_CONSECUTIVE_WRITERS)
    ) {
      const nextWriter = this.popWriter();
      nextWriter?.resolve(() => undefined); // resolve is actually the grantWrite closure which handles the arg internally
      // Wait, grantWrite doesn't take an arg, but we typed resolve as taking a release function.
      // Let's just call it. The grantWrite closure in the Promises handles everything.
      return;
    }

    // Grant as many readers as possible
    if (!this.isWriting && (!writersWaiting || this.consecutiveWriters >= this.MAX_CONSECUTIVE_WRITERS)) {
      let grantedReader = false;
      while (
        this.readWaiters.length - this.readHead > 0 &&
        this.activeReaders < this.maxConcurrentReaders
      ) {
        const nextReader = this.popReader();
        if (nextReader) {
          nextReader.resolve(() => undefined);
          grantedReader = true;
        }
      }
      if (grantedReader) {
        this.consecutiveWriters = 0;
      }
    }
  }

  /**
   * Get current lock statistics
   */
  getStats(): ReadWriteLockStats {
    return {
      activeReaders: this.activeReaders,
      isWriting: this.isWriting,
      waitingReaders: this.readWaiters.length - this.readHead,
      waitingWriters: this.writeWaiters.length - this.writeHead,
    };
  }

  /**
   * Reset disposed state so the lock can be reused after adapter reconnect
   */
  reset(): void {
    this.disposed = false;
  }

  /**
   * Force release all waiting locks (useful for shutdown)
   */
  dispose(): void {
    this.disposed = true;
    this.generation++;
    const cancelError = new ConnectionError("Database connection shutting down", "CONNECTION_CLOSED");
    
    for (let i = this.readHead; i < this.readWaiters.length; i++) {
      this.readWaiters[i]?.reject(cancelError);
    }
    
    for (let i = this.writeHead; i < this.writeWaiters.length; i++) {
      this.writeWaiters[i]?.reject(cancelError);
    }

    this.readWaiters = [];
    this.readHead = 0;
    this.writeWaiters = [];
    this.writeHead = 0;
    this.activeReaders = 0;
    this.isWriting = false;
    this.consecutiveWriters = 0;
  }
}
