import { describe, expect, it } from "vitest";
import {
  sharedLinkFromParams,
  youTubeLinkTarget,
} from "../../src/shared/sharedLink";

const ID: string = "dQw4w9WgXcQ";
const LIST: string = "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf";

describe("youTubeLinkTarget", (): void => {
  it.each([
    ["https://youtu.be/" + ID],
    ["https://youtu.be/" + ID + "?si=AbCdEf123"],
    ["https://www.youtube.com/watch?v=" + ID],
    ["https://youtube.com/watch?v=" + ID + "&t=42s"],
    ["https://m.youtube.com/watch?v=" + ID + "&feature=share"],
    ["https://music.youtube.com/watch?v=" + ID],
    ["https://www.youtube.com/shorts/" + ID],
    ["https://youtube.com/shorts/" + ID + "?si=xyz"],
    ["https://www.youtube.com/live/" + ID],
    ["https://www.youtube.com/embed/" + ID],
    ["http://www.youtube.com/watch?v=" + ID],
    ["www.youtube.com/watch?v=" + ID],
    ["youtu.be/" + ID],
  ])("reads the video id from %s", (link: string): void => {
    expect(youTubeLinkTarget(link)).toEqual({ kind: "video", videoId: ID });
  });

  it("opens the video, not the list, for a video link inside a playlist", (): void => {
    expect(
      youTubeLinkTarget(
        "https://www.youtube.com/watch?v=" + ID + "&list=" + LIST,
      ),
    ).toEqual({ kind: "video", videoId: ID });
  });

  it.each([
    ["https://www.youtube.com/playlist?list=" + LIST],
    ["https://m.youtube.com/playlist?list=" + LIST + "&si=abc"],
  ])("reads the playlist id from %s", (link: string): void => {
    expect(youTubeLinkTarget(link)).toEqual({
      kind: "playlist",
      playlistId: LIST,
    });
  });

  it.each([
    ["https://example.com/watch?v=" + ID],
    ["https://notyoutube.com/watch?v=" + ID],
    ["https://youtube.com.evil.example/watch?v=" + ID],
    ["https://www.youtube.com/"],
    ["https://www.youtube.com/@SomeChannel"],
    ["https://www.youtube.com/watch?v=short"],
    ["https://www.youtube.com/watch?v=" + ID + "x"],
    ["https://youtu.be/"],
    ["https://www.youtube.com/playlist?list=WL"],
    ["just some words"],
    [""],
  ])("ignores %s", (link: string): void => {
    expect(youTubeLinkTarget(link)).toBeNull();
  });
});

describe("sharedLinkFromParams", (): void => {
  it("is not a share when the app opens with no share params", (): void => {
    expect(sharedLinkFromParams({})).toEqual({ kind: "none" });
  });

  it("is not a share when a screen is named, even with a title param", (): void => {
    // The playlist screen carries its name in `title` too.
    expect(
      sharedLinkFromParams({ view: "playlist", pl: LIST, title: "Mine" }),
    ).toEqual({ kind: "none" });
  });

  it("reads the link from url", (): void => {
    expect(sharedLinkFromParams({ url: "https://youtu.be/" + ID })).toEqual({
      kind: "video",
      videoId: ID,
    });
  });

  it("finds the link inside text, where the YouTube app on Android puts it", (): void => {
    expect(
      sharedLinkFromParams({
        title: "A video",
        text: "Watch this: https://youtu.be/" + ID + "?si=q1w2e3 so good",
      }),
    ).toEqual({ kind: "video", videoId: ID });
  });

  it("skips other links in text until it finds a YouTube one", (): void => {
    expect(
      sharedLinkFromParams({
        text:
          "https://example.com/page and https://www.youtube.com/shorts/" + ID,
      }),
    ).toEqual({ kind: "video", videoId: ID });
  });

  it("prefers url, then text, then title", (): void => {
    const other: string = "aaaaaaaaaaa";
    expect(
      sharedLinkFromParams({
        url: "https://youtu.be/" + ID,
        text: "https://youtu.be/" + other,
      }),
    ).toEqual({ kind: "video", videoId: ID });
    expect(
      sharedLinkFromParams({
        url: "https://example.com/",
        title: "https://youtu.be/" + other,
      }),
    ).toEqual({ kind: "video", videoId: other });
  });

  it("reports a share with no YouTube link as unknown", (): void => {
    expect(
      sharedLinkFromParams({ title: "Hi", text: "https://example.com/x" }),
    ).toEqual({ kind: "unknown" });
  });

  it("reports a share with only empty params as unknown", (): void => {
    expect(sharedLinkFromParams({ text: "" })).toEqual({ kind: "unknown" });
  });
});
