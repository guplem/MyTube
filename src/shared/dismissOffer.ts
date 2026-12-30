// Whether a Watch Later removal offers "Dismiss from feed". The offer only makes
// sense for a video that the feed could still bring back.

import type { Video } from "./video";

/** False for a watched or dismissed video, and for a channel that the user does
 *  not follow, which the feed never lists. An unknown subscription still gets
 *  the offer. */
export function shouldOfferDismiss(
  video: Pick<Video, "seen" | "dismissed" | "subscribed">,
): boolean {
  return !video.seen && !video.dismissed && video.subscribed !== false;
}
