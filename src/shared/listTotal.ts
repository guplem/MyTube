// The line above a playlist-type list: how many videos, and how much time they
// still take to watch.

import { countLabel } from "./countLabel";
import type { Video } from "./video";
import { PROGRESS_FINISHED, resumeStartSeconds } from "./videoProgress";

// "6 h 40 min". Rounds up, so a list with time left never reads "0 min".
function timeLabel(seconds: number): string {
  const allMinutes: number = Math.ceil(seconds / 60);
  const hours: number = Math.floor(allMinutes / 60);
  const minutes: number = allMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

/** "23 videos · 6 h 40 min left". The time leaves out what is already watched:
 *  whole videos, and the part before a resume position. "at least" says that an
 *  unwatched video has no known length. */
export function listTotalLabel(videos: Video[]): string {
  let secondsLeft: number = 0;
  let someUnknown: boolean = false;
  for (const video of videos) {
    if (video.seen || video.progressSeconds === PROGRESS_FINISHED) continue;
    const length: number = video.durationSeconds ?? 0;
    if (length <= 0) someUnknown = true;
    else
      secondsLeft += Math.max(
        0,
        length - resumeStartSeconds(video.progressSeconds),
      );
  }
  const count: string = countLabel(videos.length, "video", "videos");
  if (secondsLeft <= 0) return count;
  return (
    count +
    " · " +
    (someUnknown ? "at least " : "") +
    timeLabel(secondsLeft) +
    " left"
  );
}
