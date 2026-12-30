import { describe, expect, it } from "vitest";
import {
  jumpTarget,
  playerShortcut,
  type KeyPress,
} from "../../src/shared/playerShortcuts";

function press(key: string, extra: Partial<KeyPress> = {}): KeyPress {
  return { key, repeat: false, modifier: false, focus: "page", ...extra };
}

describe("playerShortcut", (): void => {
  it("maps each key to its action", (): void => {
    expect(playerShortcut(press(" "))).toBe("playPause");
    expect(playerShortcut(press("ArrowLeft"))).toBe("back");
    expect(playerShortcut(press("ArrowRight"))).toBe("forward");
    expect(playerShortcut(press("n"))).toBe("next");
    expect(playerShortcut(press("p"))).toBe("previous");
    expect(playerShortcut(press("x"))).toBeNull();
  });

  it("ignores caps lock and shift", (): void => {
    expect(playerShortcut(press("N"))).toBe("next");
  });

  it("leaves browser shortcuts alone", (): void => {
    expect(playerShortcut(press("n", { modifier: true }))).toBeNull();
    expect(playerShortcut(press("ArrowLeft", { modifier: true }))).toBeNull();
  });

  it("leaves every key to a field that takes keys", (): void => {
    for (const key of [" ", "ArrowLeft", "n"])
      expect(playerShortcut(press(key, { focus: "field" })), key).toBeNull();
  });

  it("lets Space press a focused button, and keeps the other keys", (): void => {
    expect(playerShortcut(press(" ", { focus: "button" }))).toBeNull();
    expect(playerShortcut(press("n", { focus: "button" }))).toBe("next");
  });

  it("repeats a held arrow only", (): void => {
    expect(playerShortcut(press("ArrowRight", { repeat: true }))).toBe(
      "forward",
    );
    expect(playerShortcut(press("n", { repeat: true }))).toBeNull();
    expect(playerShortcut(press(" ", { repeat: true }))).toBeNull();
  });
});

describe("jumpTarget", (): void => {
  it("moves five seconds, inside the video", (): void => {
    expect(jumpTarget("forward", 100, 200)).toBe(105);
    expect(jumpTarget("back", 100, 200)).toBe(95);
    expect(jumpTarget("back", 2, 200)).toBe(0);
    expect(jumpTarget("forward", 198, 200)).toBe(200);
  });

  it("still moves when the length is not known yet", (): void => {
    expect(jumpTarget("forward", 100, 0)).toBe(105);
  });
});
