import { describe, expect, it } from "vitest";
import { shouldOfferDismiss } from "../../src/shared/dismissOffer";

describe("shouldOfferDismiss", () => {
  it("offers for a video the feed can still show", () => {
    expect(shouldOfferDismiss({ seen: false, subscribed: true })).toBe(true);
  });

  it("does not offer for a watched video", () => {
    expect(shouldOfferDismiss({ seen: true, subscribed: true })).toBe(false);
  });

  it("does not offer for a video already dismissed", () => {
    expect(
      shouldOfferDismiss({ seen: false, dismissed: true, subscribed: true }),
    ).toBe(false);
  });

  it("does not offer for a channel the user does not follow", () => {
    expect(shouldOfferDismiss({ seen: false, subscribed: false })).toBe(false);
  });

  it("offers when the subscription is unknown", () => {
    expect(shouldOfferDismiss({ seen: false })).toBe(true);
  });
});
