// Two quick taps on one toggle send two writes, and google.script.run gives no
// order guarantee. These tests pin the order the queue adds.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeyedQueue } from "../../src/shared/keyedQueue";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe("createKeyedQueue", () => {
  it("starts the first task at once", () => {
    const queue = createKeyedQueue(1000);
    const task = vi.fn(() => Promise.resolve());

    void queue("a", task);

    expect(task).toHaveBeenCalledTimes(1);
  });

  it("holds a second task on the same key until the first one settles", async () => {
    const queue = createKeyedQueue(1000);
    const first = deferred();
    const second = vi.fn(() => Promise.resolve());

    void queue("a", () => first.promise);
    void queue("a", second);
    await flush();
    expect(second).not.toHaveBeenCalled();

    first.resolve();
    await flush();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("does not hold a task on another key", () => {
    const queue = createKeyedQueue(1000);
    const other = vi.fn(() => Promise.resolve());

    void queue("a", () => deferred().promise);
    void queue("b", other);

    expect(other).toHaveBeenCalledTimes(1);
  });

  it("runs the next task after a failure, and reports each result to its own caller", async () => {
    const queue = createKeyedQueue(1000);
    const first = deferred();

    const failed = queue("a", () => first.promise);
    const next = queue("a", () => Promise.resolve());
    const check = expect(failed).rejects.toThrow("no network");
    first.reject(new Error("no network"));

    await check;
    await expect(next).resolves.toBeUndefined();
  });

  it("keeps three tasks in order", async () => {
    const queue = createKeyedQueue(1000);
    const order: number[] = [];
    const gates: Deferred[] = [deferred(), deferred(), deferred()];
    gates.forEach((gate, index) => {
      void queue("a", () => {
        order.push(index);
        return gate.promise;
      });
    });

    gates[0].resolve();
    await flush();
    expect(order).toEqual([0, 1]);
    gates[1].resolve();
    await flush();
    expect(order).toEqual([0, 1, 2]);
  });

  it("stops waiting for a task that never answers", async () => {
    const queue = createKeyedQueue(1000);
    const second = vi.fn(() => Promise.resolve());

    void queue("a", () => deferred().promise);
    void queue("a", second);
    await vi.advanceTimersByTimeAsync(999);
    expect(second).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(second).toHaveBeenCalledTimes(1);
  });
});
