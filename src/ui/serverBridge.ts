// Typed, promise-based wrappers around google.script.run, the Apps Script bridge
// for calling server functions from the browser. Centralizes the bridge typing
// so screens can `await` a server call instead of juggling success/failure
// handlers. Every function here must be an `export function` in
// src/server/main.ts.

import type { Video } from "../shared/video";
import type { PlaylistSummary } from "../shared/playlist";
import type { CommentOrder, CommentPage } from "../shared/comment";
import type { FeedPage, FeedPageOptions } from "../shared/feed";
import type { SponsorSegment } from "../shared/sponsorBlock";
import type { DeArrowSubmissionsResult } from "../shared/dearrow";
import type { Preferences } from "../shared/preferences";
import { createKeyedQueue, type KeyedQueue } from "../shared/keyedQueue";

interface ScriptRunner {
  withSuccessHandler<T>(callback: (value: T) => void): ScriptRunner;
  withFailureHandler(callback: (error: Error) => void): ScriptRunner;
  getFeedPage(options: FeedPageOptions): void;
  getVideo(videoId: string): void;
  getVideoDescription(videoId: string): void;
  getComments(videoId: string, order: CommentOrder, pageToken: string): void;
  getSponsorSegments(videoId: string, durationSeconds?: number): void;
  getDeArrowSubmissions(videoId: string): void;
  markVideoSeen(video: Video): void;
  removeVideoSeen(videoId: string): void;
  undoMarkVideoSeen(videoId: string): void;
  markVideoDismissed(videoId: string): void;
  removeVideoDismissed(videoId: string): void;
  saveVideoProgress(videoId: string, seconds: number): void;
  getVideoProgress(videoId: string): void;
  setPreference(key: string, value: string | null): void;
  importPreferences(prefs: Preferences): void;
  getHistory(): void;
  getPlaylists(): void;
  getPlaylistVideos(playlistId: string): void;
  getWatchLaterVideos(): void;
  addToWatchLater(videoId: string): void;
  removeFromWatchLater(videoId: string): void;
}
declare const google: { script: { run: ScriptRunner } };

function call<T>(invoke: (runner: ScriptRunner) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let runner = google.script.run.withSuccessHandler<T>(resolve);
    runner = runner.withFailureHandler(reject);
    invoke(runner);
  });
}

// The writes that one tap can undo go out one at a time per video: marking
// watched also changes Watch Later, so both share the video's key. A write that
// never answers holds the next one for at most this long.
const WRITE_WAIT_MS = 15000;
const inOrder: KeyedQueue = createKeyedQueue(WRITE_WAIT_MS);

function writeVideo(
  videoId: string,
  invoke: (runner: ScriptRunner) => void,
): Promise<void> {
  return inOrder("video:" + videoId, () => call<void>(invoke));
}

export function getFeedPage(options: FeedPageOptions): Promise<FeedPage> {
  return call<FeedPage>((runner) => runner.getFeedPage(options));
}

/** Null when YouTube does not return the video (deleted or private). */
export function getVideo(videoId: string): Promise<Video | null> {
  return call<Video | null>((runner) => runner.getVideo(videoId));
}

export function getVideoDescription(videoId: string): Promise<string> {
  return call<string>((runner) => runner.getVideoDescription(videoId));
}

export function getComments(
  videoId: string,
  order: CommentOrder,
  pageToken: string,
): Promise<CommentPage> {
  return call<CommentPage>((runner) =>
    runner.getComments(videoId, order, pageToken),
  );
}

export function getSponsorSegments(
  videoId: string,
  durationSeconds?: number,
): Promise<SponsorSegment[]> {
  return call<SponsorSegment[]>((runner) =>
    runner.getSponsorSegments(videoId, durationSeconds),
  );
}

export function getDeArrowSubmissions(
  videoId: string,
): Promise<DeArrowSubmissionsResult> {
  return call<DeArrowSubmissionsResult>((runner) =>
    runner.getDeArrowSubmissions(videoId),
  );
}

export function markVideoSeen(video: Video): Promise<void> {
  return writeVideo(video.videoId, (runner) => runner.markVideoSeen(video));
}

export function removeVideoSeen(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.removeVideoSeen(videoId));
}

export function undoMarkVideoSeen(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.undoMarkVideoSeen(videoId));
}

export function markVideoDismissed(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.markVideoDismissed(videoId));
}

export function removeVideoDismissed(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.removeVideoDismissed(videoId));
}

export function saveVideoProgress(
  videoId: string,
  seconds: number,
): Promise<void> {
  // Its own key: a position save must not wait for a toggle, but two saves must
  // land in order, or an older position wins.
  return inOrder("progress:" + videoId, () =>
    call<void>((runner) => runner.saveVideoProgress(videoId, seconds)),
  );
}

export function getVideoProgress(videoId: string): Promise<number> {
  return call<number>((runner) => runner.getVideoProgress(videoId));
}

export function setPreference(
  key: string,
  value: string | null,
): Promise<void> {
  return inOrder("preference:" + key, () =>
    call<void>((runner) => runner.setPreference(key, value)),
  );
}

export function importPreferences(prefs: Preferences): Promise<void> {
  return call<void>((runner) => runner.importPreferences(prefs));
}

export function getHistory(): Promise<Video[]> {
  return call<Video[]>((runner) => runner.getHistory());
}

export function getPlaylists(): Promise<PlaylistSummary[]> {
  return call<PlaylistSummary[]>((runner) => runner.getPlaylists());
}

export function getPlaylistVideos(playlistId: string): Promise<Video[]> {
  return call<Video[]>((runner) => runner.getPlaylistVideos(playlistId));
}

export function getWatchLaterVideos(): Promise<Video[]> {
  return call<Video[]>((runner) => runner.getWatchLaterVideos());
}

export function addToWatchLater(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.addToWatchLater(videoId));
}

export function removeFromWatchLater(videoId: string): Promise<void> {
  return writeVideo(videoId, (runner) => runner.removeFromWatchLater(videoId));
}
