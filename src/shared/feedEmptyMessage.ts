// What the feed says when it has no video to show.

/** An empty feed has three causes, and each one asks for something else. */
export function feedEmptyMessage(
  failedChannels: number,
  totalChannels: number,
): string {
  if (totalChannels === 0)
    return (
      "You are not subscribed to any channel yet. Subscribe on YouTube, " +
      "then tap Force refresh."
    );
  // New videos can be in the channels that failed, so never "caught up".
  if (failedChannels > 0)
    return "No videos to show, but some channels couldn't load. Try again later.";
  return "You're all caught up. The filters above can also hide videos.";
}
