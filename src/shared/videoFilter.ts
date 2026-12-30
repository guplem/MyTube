// The filter field of Watch Later, playlists and History.

import { filterByText } from "./textFilter";
import type { Video } from "./video";

/** The videos whose title or channel contains the query. Both titles count, so
 *  a video is found by the one on show and by the uploader's own. */
export function filterVideos(videos: Video[], query: string): Video[] {
  return filterByText(videos, query, (video: Video): string[] => [
    video.title,
    video.communityTitle ?? "",
    video.channelTitle,
  ]);
}
