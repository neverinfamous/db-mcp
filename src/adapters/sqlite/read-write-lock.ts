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
  grant: () => void;
  reject: (err: Error) => void;
}

export class ReadWriteLock {
  private activeReaders = 0;
  private isWriting = false;
  
  private readWaiters: (LockRequest | undefined)[] = [];
  private readHead = 0;

  private writeWaiters: (LockRequest | undefined)[] = [];
  private writeHead = 0;
  
  private readonly maxConcurrentReaders: number;
  private consecutiveWriters = 0;
  private disposed = false;
  // [INVARIANT]: Incremented on reset/dispose so stale release() closures from prior generations cannot corrupt activeReaders/isWriting.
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

  private createReadRelease(gen: number): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseRead(gen);
    };
  }

  private createWriteRelease(gen: number): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseWrite(gen);
    };
  }

  /**
   * Acquire a read lock.
   * Multiple readers can acquire the lock simultaneously up to maxConcurrentReaders.
   * If a writer is currently active OR there are writers waiting (fairness),
   * the read request is queued.
   */
  acquireRead(): Promise<() => void> {
    if (this.disposed) {
      return Promise.reject(
        new ConnectionError(
          "Database connection shutting down",
          "CONNECTION_CLOSED",
        ),
      );
    }
    const writersWaiting = this.writeWaiters.length - this.writeHead > 0;
    if (
      !this.isWriting &&
      (!writersWaiting || this.consecutiveWriters >= this.MAX_CONSECUTIVE_WRITERS) &&
      this.activeReaders < this.maxConcurrentReaders
    ) {
      this.activeReaders++;
      return Promise.resolve(this.createReadRelease(this.generation));
    }

    return new Promise<() => void>((resolve, reject) => {
      const grant = (): void => {
        if (this.disposed) {
          reject(
            new ConnectionError(
              "Database connection shutting down",
              "CONNECTION_CLOSED",
            ),
          );
          return;
        }
        this.activeReaders++;
        resolve(this.createReadRelease(this.generation));
      };
      this.readWaiters.push({ grant, reject });
    });
  }

  /**
   * Acquire a write lock.
   * Writers have exclusive access.
   * If there are active readers or an active writer, the write request is queued.
   */
  acquireWrite(): Promise<() => void> {
    if (this.disposed) {
      return Promise.reject(
        new ConnectionError(
          "Database connection shutting down",
          "CONNECTION_CLOSED",
        ),
      );
    }
    if (!this.isWriting && this.activeReaders === 0) {
      this.isWriting = true;
      this.consecutiveWriters++;
      return Promise.resolve(this.createWriteRelease(this.generation));
    }

    return new Promise<() => void>((resolve, reject) => {
      const grant = (): void => {
        if (this.disposed) {
          reject(
            new ConnectionError(
              "Database connection shutting down",
              "CONNECTION_CLOSED",
            ),
          );
          return;
        }
        this.isWriting = true;
        this.consecutiveWriters++;
        resolve(this.createWriteRelease(this.generation));
      };
      this.writeWaiters.push({ grant, reject });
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
    const req = this.readWaiters[this.readHead];
    this.readWaiters[this.readHead++] = undefined;
    if (this.readHead >= this.readWaiters.length) {
      this.readWaiters = [];
      this.readHead = 0;
    } else if (this.readHead > 100 && this.readHead * 2 >= this.readWaiters.length) {
      this.readWaiters = this.readWaiters.slice(this.readHead);
      this.readHead = 0;
    }
    return req;
  }

  private popWriter(): LockRequest | undefined {
    if (this.writeHead >= this.writeWaiters.length) return undefined;
    const req = this.writeWaiters[this.writeHead];
    this.writeWaiters[this.writeHead++] = undefined;
    if (this.writeHead >= this.writeWaiters.length) {
      this.writeWaiters = [];
      this.writeHead = 0;
    } else if (this.writeHead > 100 && this.writeHead * 2 >= this.writeWaiters.length) {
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
      this.popWriter()?.grant();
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
          nextReader.grant();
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
