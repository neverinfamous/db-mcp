import { describe, it, expect } from "vitest";
import { ReadWriteLock } from "../../../src/adapters/sqlite/read-write-lock.js";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("ReadWriteLock", () => {
  it("allows multiple concurrent readers", async () => {
    const lock = new ReadWriteLock({ maxConcurrentReaders: 3 });

    const r1 = await lock.acquireRead();
    const r2 = await lock.acquireRead();
    const r3 = await lock.acquireRead();

    expect(lock.getStats().activeReaders).toBe(3);
    expect(lock.getStats().waitingReaders).toBe(0);

    // 4th reader should be queued
    let r4Acquired = false;
    const r4Promise = lock.acquireRead().then((release) => {
      r4Acquired = true;
      return release;
    });

    await delay(10);
    expect(r4Acquired).toBe(false);
    expect(lock.getStats().waitingReaders).toBe(1);

    // Release one, r4 should acquire
    r1();
    const r4 = await r4Promise;
    expect(r4Acquired).toBe(true);
    expect(lock.getStats().activeReaders).toBe(3);

    r2();
    r3();
    r4();
    expect(lock.getStats().activeReaders).toBe(0);
  });

  it("gives exclusive access to writers", async () => {
    const lock = new ReadWriteLock();

    const w1 = await lock.acquireWrite();
    expect(lock.getStats().isWriting).toBe(true);

    let r1Acquired = false;
    const r1Promise = lock.acquireRead().then((release) => {
      r1Acquired = true;
      return release;
    });

    let w2Acquired = false;
    const w2Promise = lock.acquireWrite().then((release) => {
      w2Acquired = true;
      return release;
    });

    await delay(10);
    expect(r1Acquired).toBe(false);
    expect(w2Acquired).toBe(false);
    expect(lock.getStats().waitingReaders).toBe(1);
    expect(lock.getStats().waitingWriters).toBe(1);

    // Release writer 1
    w1();

    // Writers have priority over readers when waiting
    const w2 = await w2Promise;
    expect(w2Acquired).toBe(true);
    expect(r1Acquired).toBe(false);

    w2();
    const r1 = await r1Promise;
    expect(r1Acquired).toBe(true);
    r1();
  });

  it("prevents writer starvation (fairness)", async () => {
    const lock = new ReadWriteLock();

    const r1 = await lock.acquireRead();

    let w1Acquired = false;
    const w1Promise = lock.acquireWrite().then((release) => {
      w1Acquired = true;
      return release;
    });

    await delay(10);
    expect(w1Acquired).toBe(false);

    // A new reader arrives. Because a writer is waiting, the reader should be queued.
    let r2Acquired = false;
    const r2Promise = lock.acquireRead().then((release) => {
      r2Acquired = true;
      return release;
    });

    await delay(10);
    expect(r2Acquired).toBe(false);
    expect(lock.getStats().waitingReaders).toBe(1);

    // Release first reader. Writer should now acquire.
    r1();
    const w1 = await w1Promise;
    expect(w1Acquired).toBe(true);
    expect(r2Acquired).toBe(false);

    // Release writer. Second reader should now acquire.
    w1();
    const r2 = await r2Promise;
    expect(r2Acquired).toBe(true);
    r2();
  });

  it("yields to waiting readers after MAX_CONSECUTIVE_WRITERS writers (M1)", async () => {
    const lock = new ReadWriteLock();
    const order: string[] = [];

    // Acquire initial write lock so subsequent requests queue up.
    const w0 = await lock.acquireWrite();

    let readerAcquired = false;
    const readerPromise = lock.acquireRead().then((rel) => {
      readerAcquired = true;
      order.push("reader");
      return rel;
    });

    // Queue 6 more writers while reader is waiting (MAX_CONSECUTIVE_WRITERS = 5).
    const writerPromises: Array<Promise<() => void>> = [];
    for (let i = 1; i <= 6; i++) {
      writerPromises.push(
        lock.acquireWrite().then((rel) => {
          order.push(`writer-${i}`);
          return rel;
        }),
      );
    }

    // Grant writers 1..4 (plus w0 makes 5 consecutive writers).
    w0();
    for (let i = 0; i < 4; i++) {
      const rel = await writerPromises[i];
      expect(readerAcquired).toBe(false);
      rel?.();
    }

    // After 5 consecutive writers, the waiting reader MUST be granted before writer 5 & 6.
    const rRel = await readerPromise;
    expect(readerAcquired).toBe(true);
    expect(order.indexOf("reader")).toBe(4);
    rRel();

    for (let i = 4; i < 6; i++) {
      const rel = await writerPromises[i];
      rel?.();
    }
    expect(order).toEqual([
      "writer-1",
      "writer-2",
      "writer-3",
      "writer-4",
      "reader",
      "writer-5",
      "writer-6",
    ]);
  });

  it("allows lock re-acquisition after dispose() + reset() on reconnect", async () => {
    const lock = new ReadWriteLock({ maxConcurrentReaders: 2 });
    const r1 = await lock.acquireRead();
    r1();

    lock.dispose();
    await expect(lock.acquireRead()).rejects.toThrow("Database connection shutting down");

    lock.reset();
    const r2 = await lock.acquireRead();
    expect(lock.getStats().activeReaders).toBe(1);
    r2();

    const w1 = await lock.acquireWrite();
    expect(lock.getStats().isWriting).toBe(true);
    w1();
    expect(lock.getStats().isWriting).toBe(false);
  });
});
