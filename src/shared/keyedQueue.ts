// Runs the tasks of one key one after the other, and tasks of different keys
// side by side. The browser sends every write on a video through it
// (src/ui/serverBridge.ts): google.script.run gives no order guarantee, so
// without the queue the undo of a quick second tap can reach the server before
// the write that it undoes, and the first write then wins.

import { settleWithin } from "./settleWithin";

export type KeyedQueue = (
  key: string,
  task: () => Promise<void>,
) => Promise<void>;

/** `maxWaitMs` bounds how long a task waits for the one before it, so a call
 *  that never answers cannot block its key for the rest of the session. */
export function createKeyedQueue(maxWaitMs: number): KeyedQueue {
  // The last task of each busy key. An idle key has no entry.
  const tails: Map<string, Promise<void>> = new Map();

  return (key: string, task: () => Promise<void>): Promise<void> => {
    const previous: Promise<void> | undefined = tails.get(key);
    // With nothing to wait for, start in this same tick: the user can leave
    // the page right after a tap.
    const result: Promise<void> = previous
      ? settleWithin(previous, maxWaitMs, undefined).then(task)
      : task();
    tails.set(key, result);
    const release = (): void => {
      if (tails.get(key) === result) tails.delete(key);
    };
    result.then(release, release);
    return result;
  };
}
