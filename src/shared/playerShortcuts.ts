// The player's keyboard shortcuts. They reach the app only while its own page
// has the focus: after a click on the video, YouTube's frame takes the keys.

export type ShortcutAction =
  "playPause" | "back" | "forward" | "next" | "previous";

export interface KeyPress {
  /** KeyboardEvent.key. */
  key: string;
  /** The key is held down. */
  repeat: boolean;
  /** Ctrl, Alt or Meta is down, so the browser owns the key. */
  modifier: boolean;
  /** What has the focus: a control that uses keys itself (text field, select),
   *  a button or link, or nothing special. */
  focus: "field" | "button" | "page";
}

const JUMP_SECONDS = 5; // the same step as YouTube's arrow keys

/** What a key press does in the player, or null to leave it to the browser. */
export function playerShortcut(press: KeyPress): ShortcutAction | null {
  if (press.modifier || press.focus === "field") return null;
  if (press.key === "ArrowLeft") return "back";
  if (press.key === "ArrowRight") return "forward";
  // A held key would skip through the whole queue, or flicker play and pause.
  if (press.repeat) return null;
  // Space presses a focused button, and must keep doing that.
  if (press.key === " ") return press.focus === "button" ? null : "playPause";
  const letter: string = press.key.toLowerCase();
  if (letter === "n") return "next";
  if (letter === "p") return "previous";
  return null;
}

/** Where an arrow key moves the playback. A duration of 0 means "not known
 *  yet" (see progressToStore), so it sets no end. */
export function jumpTarget(
  direction: "back" | "forward",
  currentSeconds: number,
  durationSeconds: number,
): number {
  if (direction === "back") return Math.max(0, currentSeconds - JUMP_SECONDS);
  const target: number = currentSeconds + JUMP_SECONDS;
  return durationSeconds > 0 ? Math.min(durationSeconds, target) : target;
}
