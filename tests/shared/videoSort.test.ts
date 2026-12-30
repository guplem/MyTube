import { describe, expect, it } from "vitest";
import { sortByLength } from "../../src/shared/videoSort";
import { makeVideo } from "../helpers/fixtures";
import type { Video } from "../../src/shared/video";

const list: Video[] = [
  makeVideo({ videoId: "long", durationSeconds: 3000 }),
  makeVideo({ videoId: "unknown", durationSeconds: undefined }),
  makeVideo({ videoId: "short", durationSeconds: 60 }),
  makeVideo({ videoId: "live", durationSeconds: 0 }),
  makeVideo({ videoId: "middle", durationSeconds: 600 }),
];

function ids(videos: Video[]): string[] {
  return videos.map((video: Video): string => video.videoId);
}

describe("sortByLength", (): void => {
  it("puts the shortest first and unknown lengths last", (): void => {
    expect(ids(sortByLength(list, "shortest"))).toEqual([
      "short",
      "middle",
      "long",
      "unknown",
      "live",
    ]);
  });

  it("puts the longest first and still keeps unknown lengths last", (): void => {
    expect(ids(sortByLength(list, "longest"))).toEqual([
      "long",
      "middle",
      "short",
      "unknown",
      "live",
    ]);
  });

  it("leaves the given list as it is", (): void => {
    const before: string[] = ids(list);
    sortByLength(list, "shortest");
    expect(ids(list)).toEqual(before);
  });
});
