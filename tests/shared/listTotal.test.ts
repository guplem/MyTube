import { describe, expect, it } from "vitest";
import { listTotalLabel } from "../../src/shared/listTotal";
import { PROGRESS_FINISHED } from "../../src/shared/videoProgress";
import { makeVideo } from "../helpers/fixtures";

describe("listTotalLabel", (): void => {
  it("adds the lengths of the videos", (): void => {
    expect(
      listTotalLabel([
        makeVideo({ durationSeconds: 3600 }),
        makeVideo({ durationSeconds: 1500 }),
      ]),
    ).toBe("2 videos · 1 h 25 min left");
  });

  it("leaves out watched time: seen, finished, and the part already played", (): void => {
    expect(
      listTotalLabel([
        makeVideo({ durationSeconds: 3600, seen: true }),
        makeVideo({
          durationSeconds: 3600,
          progressSeconds: PROGRESS_FINISHED,
        }),
        makeVideo({ durationSeconds: 1800, progressSeconds: 600 }),
      ]),
    ).toBe("3 videos · 20 min left");
  });

  it("says 'at least' when an unwatched video has no known length", (): void => {
    expect(
      listTotalLabel([
        makeVideo({ durationSeconds: 600 }),
        makeVideo({ durationSeconds: undefined }),
      ]),
    ).toBe("2 videos · at least 10 min left");
  });

  it("does not count a watched video of unknown length as missing", (): void => {
    expect(
      listTotalLabel([
        makeVideo({ durationSeconds: 600 }),
        makeVideo({ durationSeconds: undefined, seen: true }),
      ]),
    ).toBe("2 videos · 10 min left");
  });

  it("shows whole hours alone, and rounds a short rest up to a minute", (): void => {
    expect(listTotalLabel([makeVideo({ durationSeconds: 7200 })])).toBe(
      "1 video · 2 h left",
    );
    expect(listTotalLabel([makeVideo({ durationSeconds: 20 })])).toBe(
      "1 video · 1 min left",
    );
  });

  it("shows the count alone when no time is left or known", (): void => {
    expect(listTotalLabel([makeVideo({ seen: true })])).toBe("1 video");
    expect(listTotalLabel([makeVideo({ durationSeconds: undefined })])).toBe(
      "1 video",
    );
    expect(listTotalLabel([])).toBe("0 videos");
  });
});
