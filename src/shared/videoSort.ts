// The sort by length on playlist screens.

import type { Video } from "./video";

/** Returns a copy sorted by length. A video with no known length (an announced
 *  or live one, or a failed lookup) goes last in both directions: at the top it
 *  would read as the shortest or the longest. */
export function sortByLength(
  videos: Video[],
  first: "shortest" | "longest",
): Video[] {
  const direction: number = first === "shortest" ? 1 : -1;
  return videos.slice().sort((a: Video, b: Video): number => {
    const lengthA: number = a.durationSeconds ?? 0;
    const lengthB: number = b.durationSeconds ?? 0;
    if (lengthA <= 0 || lengthB <= 0)
      return Number(lengthA <= 0) - Number(lengthB <= 0);
    return (lengthA - lengthB) * direction;
  });
}
