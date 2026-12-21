import { describe, expect, it } from "vitest";
import {
  ReadingStateSaver,
  waitForPendingStateWrites,
  type ReadingSnapshot,
} from "./save";

interface PendingWrite {
  snapshot: ReadingSnapshot;
  resolve: () => void;
  reject: (e: Error) => void;
}

function deferredWriter() {
  const writes: PendingWrite[] = [];
  const write = (snapshot: ReadingSnapshot) => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    writes.push({ snapshot, resolve, reject });
    return promise;
  };
  return { writes, write };
}

describe("ReadingStateSaver", () => {
  it("ignores updates and flushes before activation and for no-op updates", async () => {
    const { writes, write } = deferredWriter();
    const saver = new ReadingStateSaver(write);
    saver.update({ page: 4 });
    await saver.flush();
    expect(writes).toHaveLength(0);

    saver.activate({ page: 2, offset: 0.25, zoom: null });
    saver.update({ page: 2, offset: 0.25, zoom: null });
    expect(saver.hasPending()).toBe(false);
    await saver.flush();
    expect(writes).toHaveLength(0);
  });

  it("writes changed snapshots and clears pending only on success", async () => {
    const { writes, write } = deferredWriter();
    const saver = new ReadingStateSaver(write);
    saver.activate({ page: 1, offset: 0, zoom: null });
    saver.update({ page: 3, offset: 0.5 });
    expect(saver.hasPending()).toBe(true);
    const flushing = saver.flush();
    expect(writes).toHaveLength(1);
    expect(writes[0].snapshot).toEqual({ page: 3, offset: 0.5, zoom: null });
    expect(saver.hasPending()).toBe(true);

    writes[0].reject(new Error("offline"));
    await flushing;
    expect(saver.hasPending()).toBe(true);
  });

  it("exposes a barrier for pending writes across route transitions", async () => {
    const { writes, write } = deferredWriter();
    const saver = new ReadingStateSaver(write);
    saver.activate({ page: 1, offset: 0, zoom: null });
    saver.update({ page: 4 });
    const flushing = saver.flush();
    let settled = false;
    const barrier = waitForPendingStateWrites().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    writes[0].resolve();
    await flushing;
    await barrier;
    expect(settled).toBe(true);
  });

  it("does not let an older save clear newer changes", async () => {
    const { writes, write } = deferredWriter();
    const saver = new ReadingStateSaver(write);
    saver.activate({ page: 1, offset: 0, zoom: null });

    saver.update({ page: 2 });
    const first = saver.flush();
    expect(writes.map((w) => w.snapshot.page)).toEqual([2]);

    saver.update({ offset: 0.4 });
    const second = saver.flush();
    expect(writes).toHaveLength(1);

    writes[0].resolve();
    await first;
    await Promise.resolve();
    await Promise.resolve();
    expect(writes).toHaveLength(2);
    expect(writes[1].snapshot).toEqual({ page: 2, offset: 0.4, zoom: null });
    expect(saver.hasPending()).toBe(true);

    writes[1].resolve();
    await second;
    expect(saver.hasPending()).toBe(false);
  });
});
