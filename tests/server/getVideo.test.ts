// One video on its own, for a player with no list behind it: a link shared to
// the app, or a reload of a player opened from the feed. It must carry the same
// facts as a list video. Without them the player shows no title, starts from
// 0:00, and "Mark watched" stores a blank history entry.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installAppsScriptMocks,
  uninstallAppsScriptMocks,
  type AppsScriptMocks,
} from "../helpers/appsScriptMock";
import {
  getVideo,
  markVideoDismissed,
  markVideoSeen,
  saveVideoProgress,
} from "../../src/server/main";
import { makeVideo } from "../helpers/fixtures";

let mocks: AppsScriptMocks;

beforeEach(() => {
  mocks = installAppsScriptMocks();
  mocks.youtube.Videos = {
    list: (_part: unknown, params: { id: string }) => ({
      items:
        params.id === "known"
          ? [
              {
                id: "known",
                snippet: {
                  title: "A title",
                  channelId: "C1",
                  channelTitle: "Chan",
                  publishedAt: "2026-06-20T10:00:00Z",
                  thumbnails: { medium: { url: "https://i.ytimg.com/m.jpg" } },
                },
                contentDetails: { duration: "PT10M" },
              },
            ]
          : [],
    }),
  };
});
afterEach(() => {
  uninstallAppsScriptMocks();
});

describe("getVideo", () => {
  it("returns the video's facts and its length", () => {
    expect(getVideo("known")).toMatchObject({
      videoId: "known",
      title: "A title",
      channelId: "C1",
      channelTitle: "Chan",
      thumbnailUrl: "https://i.ytimg.com/m.jpg",
      publishedAt: "2026-06-20T10:00:00Z",
      durationSeconds: 600,
      seen: false,
      dismissed: false,
    });
  });

  it("carries the user's own state for the video", () => {
    saveVideoProgress("known", 120);
    markVideoSeen(makeVideo({ videoId: "known" }));
    markVideoDismissed("known");

    expect(getVideo("known")).toMatchObject({
      progressSeconds: 120,
      seen: true,
      dismissed: true,
    });
  });

  it("returns null for a video that YouTube does not return", () => {
    expect(getVideo("deleted")).toBeNull();
  });
});
