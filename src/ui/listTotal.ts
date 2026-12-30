// Keeps the count-and-time line of a playlist-type list current. The line reads
// the live Video objects, so optimistic() repaints it after every change. It
// sits outside main.ts so that optimistic() can reach it without a cycle.

import { listTotalLabel } from "../shared/listTotal";
import type { Video } from "../shared/video";

let paintCurrent: (() => void) | null = null;

/** The line for one list. videosNow returns the videos that the line counts. */
export function createListTotal(videosNow: () => Video[]): HTMLElement {
  const line: HTMLElement = document.createElement("span");
  line.className = "list-total";
  paintCurrent = (): void => {
    line.textContent = listTotalLabel(videosNow());
  };
  return line;
}

/** Repaints the line of the newest list. Does nothing when no list has one. */
export function paintListTotal(): void {
  paintCurrent?.();
}
