import { describe, expect, it } from "vitest";
import { filterVideos } from "../../src/shared/videoFilter";
import { makeVideo } from "../helpers/fixtures";
import type { Video } from "../../src/shared/video";

const list: Video[] = [
  makeVideo({ videoId: "a", title: "Oak TABLE build", channelTitle: "Wood" }),
  makeVideo({ videoId: "b", title: "Vlog", channelTitle: "Música Viva" }),
  makeVideo({
    videoId: "c",
    title: "YOU WON'T BELIEVE",
    channelTitle: "News",
    communityTitle: "A new table tennis record",
  }),
];

function found(query: string): string[] {
  return filterVideos(list, query).map((video: Video): string => video.videoId);
}

describe("filterVideos", (): void => {
  it("keeps the whole list for an empty or blank query", (): void => {
    expect(filterVideos(list, "")).toBe(list);
    expect(filterVideos(list, "  ")).toBe(list);
  });

  it("matches the title and the community title, in list order", (): void => {
    expect(found("table")).toEqual(["a", "c"]);
  });

  it("matches the channel, without case or accents", (): void => {
    expect(found(" musica ")).toEqual(["b"]);
  });

  it("does not match across the end of one text and the start of another", (): void => {
    expect(found("build wood")).toEqual([]);
  });

  it("returns nothing when nothing matches", (): void => {
    expect(found("zzz")).toEqual([]);
  });
});
