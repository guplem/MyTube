// Each list video says whether the user follows its channel, read from the
// cached subscription list alone: the flag must never cost an API call.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installAppsScriptMocks,
  uninstallAppsScriptMocks,
  type AppsScriptMocks,
} from "../helpers/appsScriptMock";
import { makeVideo } from "../helpers/fixtures";
import { getHistory, markVideoSeen } from "../../src/server/main";

let mocks: AppsScriptMocks;

beforeEach(() => {
  mocks = installAppsScriptMocks();
  // No Subscriptions stub: an API call would throw.
});
afterEach(() => {
  uninstallAppsScriptMocks();
});

function seedChannels(channelIds: string[], fetchedAt: number): void {
  const json = JSON.stringify({
    fetchedAt,
    channels: channelIds.map((channelId) => ({ channelId, title: "" })),
  });
  // Two properties, as a long list is stored.
  mocks.userProperties.setProperty("subscriptionChannels", json.slice(0, 40));
  mocks.userProperties.setProperty("subscriptionChannels_1", json.slice(40));
}

describe("the subscribed flag", () => {
  it("tells a followed channel from another one, even with an expired list", () => {
    seedChannels(["followed"], 0);
    markVideoSeen(makeVideo({ videoId: "a", channelId: "followed" }));
    markVideoSeen(makeVideo({ videoId: "b", channelId: "other" }));
    const before = mocks.userProperties.getPropertiesCalls;

    const flags = getHistory().map((video) => [
      video.videoId,
      video.subscribed,
    ]);

    expect(flags).toEqual([
      ["b", false],
      ["a", true],
    ]);
    // One read for the history itself and one shared by every flag.
    expect(mocks.userProperties.getPropertiesCalls - before).toBe(2);
  });

  it("stays unset without a stored list or a channel id", () => {
    markVideoSeen(makeVideo({ videoId: "a", channelId: "other" }));
    expect(getHistory()[0].subscribed).toBeUndefined();

    seedChannels(["followed"], Date.now());
    markVideoSeen(makeVideo({ videoId: "b", channelId: "" }));
    expect(getHistory()[0].subscribed).toBeUndefined();
  });
});
