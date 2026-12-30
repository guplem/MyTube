// A user playlist as shown in the Playlists screen. The videos themselves are
// fetched separately and normalized to Video[] (see PLAN.md sections 5 and 13).

import { filterByText } from "./textFilter";

export interface PlaylistSummary {
  playlistId: string;
  title: string;
  itemCount: number;
  /** The playlist's cover, from the same snippet (no extra quota). Empty when
   *  YouTube sends none. */
  thumbnailUrl: string;
}

/** The playlists whose title contains the query, in their own order. A blank
 *  query keeps them all. Case and accents do not matter. */
export function filterPlaylists(
  playlists: PlaylistSummary[],
  query: string,
): PlaylistSummary[] {
  return filterByText(
    playlists,
    query,
    (playlist: PlaylistSummary): string[] => [playlist.title],
  );
}
