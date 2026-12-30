import { describe, expect, it } from "vitest";
import { feedEmptyMessage } from "../../src/shared/feedEmptyMessage";

describe("feedEmptyMessage", (): void => {
  it("says the user is caught up, and that filters can hide videos", (): void => {
    const message: string = feedEmptyMessage(0, 40);
    expect(message).toContain("all caught up");
    expect(message).toContain("filters");
  });

  it("never says caught up when some channels failed", (): void => {
    const message: string = feedEmptyMessage(3, 40);
    expect(message).not.toContain("caught up");
    expect(message).toContain("couldn't load");
  });

  it("points an account with no subscriptions to YouTube", (): void => {
    expect(feedEmptyMessage(0, 0)).toContain("Subscribe");
  });
});
