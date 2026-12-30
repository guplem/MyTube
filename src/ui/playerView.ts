// The player screen. Embeds the YouTube IFrame player with basic controls and
// no recommendation rabbit hole: when a video ends it shows a "next / back" card
// (or auto-advances if the Autoplay setting is on), so the YouTube end-screen never takes
// over. Reused by every screen that plays a list. Input is an ordered Video[]
// queue plus a start index. See PLAN.md section 13.
//
// The player is URL-driven: prev/next, autoplay, and the end card do NOT change
// the video directly. They call onNavigate, which the router turns into a history
// push; the router then drives playback via the returned controller's goToVideo.
// So every video is its own history entry, and back/forward update this same
// player in place (loadVideoById) instead of reloading the iframe.

import type { Video } from "../shared/video";
import type { VideoComment, CommentOrder } from "../shared/comment";
import type { Chapter } from "../shared/chapters";
import { captionSizeStep } from "../shared/captionSize";
import { parseChapters } from "../shared/chapters";
import type { SponsorSegment } from "../shared/sponsorBlock";
import type {
  CommunityTitleReason,
  DeArrowSubmissionsResult,
} from "../shared/dearrow";
import {
  sponsorCategoryLabel,
  sponsorSkipDecision,
} from "../shared/sponsorBlock";
import {
  getVideoDescription,
  getComments,
  getDeArrowSubmissions,
  getSponsorSegments,
  markVideoSeen,
  removeVideoSeen,
  saveVideoProgress,
  addToWatchLater,
  removeFromWatchLater,
  getVideoProgress,
} from "./serverBridge";
import {
  PROGRESS_FINISHED,
  progressToStore,
  resumeStartSeconds,
  shouldSuggestWatched,
  staleResumeCorrection,
} from "../shared/videoProgress";
import { watchLaterAfterSeenToggle } from "../shared/watchLaterAfterSeen";
import { dropStaleFeedPage } from "./feedPageCache";
import { getBoolPreference, setBoolPreference } from "./preferences";
import {
  THEATER_PREF,
  THEATER_DEFAULT,
  SPONSOR_SKIP_PREF,
  SPONSOR_SKIP_DEFAULT,
  AUTOPLAY_PREF,
  AUTOPLAY_DEFAULT,
  readStoredPlaybackRate,
  readStoredCaptionSize,
  storePlaybackRate,
} from "./playerPreferences";
import { optimistic } from "./optimistic";
import { carryLinkedPreviewTaps, isPreviewVideo } from "./previewTaps";
import { settleWithin } from "../shared/settleWithin";
import { showHint, showToast } from "./toast";
import { createScreenWakeLockHolder } from "./screenWakeLock";
import {
  communityTitlesOn,
  displayTitle,
  titleCaseFixOn,
} from "./titlePreferences";
import {
  communityTitleDisagrees,
  explainCommunityTitle,
  originalTitleHint,
  pickDisplayTitle,
} from "../shared/dearrow";
import {
  skeletonComments,
  skeletonDescription,
  skeletonInfoRows,
} from "./skeleton";
import { formatDate, formatDuration } from "./videoListView";
import { formatFullUploadTime, formatUploadTime } from "../shared/uploadTime";
import { upcomingLabel } from "../shared/upcoming";
import { compactNumber } from "../shared/countLabel";
import {
  jumpTarget,
  playerShortcut,
  type KeyPress,
} from "../shared/playerShortcuts";
import { queuePosition } from "../shared/queuePosition";
import { scrollBehavior } from "./motion";
import { trackWatchLaterChange } from "./listSnapshots";

// How often the live position is checked against the segment list. The check
// is local getCurrentTime polling with no request, so it can be brisk; it has
// to be, because every polled millisecond is sponsor content the viewer still
// hears before the jump.
const SPONSOR_POLL_MS = 250;

// Minimal typing for the YouTube IFrame Player API (loaded from youtube.com).
interface YouTubePlayerEvent {
  data: number;
}
interface YouTubePlayerReadyEvent {
  target: YouTubePlayer;
}
interface YouTubePlayerOptions {
  videoId: string;
  playerVars?: Record<string, number | string>;
  events?: {
    onReady?: (event: YouTubePlayerReadyEvent) => void;
    onStateChange?: (event: YouTubePlayerEvent) => void;
    /** Fires when the viewer picks a speed from YouTube's own controls; data is the new rate. */
    onPlaybackRateChange?: (event: YouTubePlayerEvent) => void;
    /** Fires when a player module (such as captions) loads or unloads. */
    onApiChange?: () => void;
  };
}
interface YouTubePlayer {
  loadVideoById(videoId: string, startSeconds?: number): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  /** Current playback position in seconds; polled to track the active chapter. */
  getCurrentTime(): number;
  /** Video length in seconds; 0 until the video's metadata loads. */
  getDuration(): number;
  /** Suggests a playback speed (1 = normal); clamped to the video's allowed rates. */
  setPlaybackRate(suggestedRate: number): void;
  playVideo(): void;
  pauseVideo(): void;
  /** One of the PLAYER_STATE_* values. */
  getPlayerState(): number;
  /** Sets an option of a loaded module. Not documented by the IFrame API;
   *  used only for setOption("captions", "fontSize", step). */
  setOption(module: string, option: string, value: number): void;
  destroy(): void;
}
interface YouTubeNamespace {
  Player: new (
    element: HTMLElement,
    options: YouTubePlayerOptions,
  ) => YouTubePlayer;
}
type PlayerTab = "description" | "chapters" | "comments" | "info";

// What has the keyboard focus, for the shortcuts.
function focusKind(target: EventTarget | null): KeyPress["focus"] {
  if (!(target instanceof Element)) return "page";
  if (target.closest("input, select, textarea")) return "field";
  return target.closest("button, a") ? "button" : "page";
}

// The width from which the details below the video split into two columns.
const WIDE_DETAILS_QUERY: string = "(min-width: 1100px)";

// The Info tab's value for a fact that has no data. One short mark instead of
// words like "none" or "unknown" lets the eye skip empty rows.
const INFO_EMPTY = "-";

// The Info tab's words for each outcome of the title policy.
const TITLE_REASON_TEXT: Record<CommunityTitleReason, string> = {
  locked: "a DeArrow moderator locked this title",
  "top-voted": "it has the most votes",
  "no-submissions": "nobody submitted a title",
  "locked-original": "a DeArrow moderator locked the YouTube title",
  "only-original": "every submission keeps the YouTube title",
  "all-downvoted": "every other title has negative votes",
};

const PLAYER_STATE_ENDED = 0;
const PLAYER_STATE_PLAYING = 1;
const PLAYER_STATE_PAUSED = 2;

// Minimal typing for screen.orientation lock/unlock: lock() is implemented
// only by Chromium (and TypeScript's DOM lib no longer declares it), so type
// just the two members used and treat both as optional.
interface OrientationLocker {
  lock?: (mode: string) => Promise<void>;
  unlock?: () => void;
}

// How often the playing position is persisted for resume. Each save is an Apps
// Script round-trip against a daily PropertiesService quota, so it must not be
// too eager; but closing the tab can never be caught reliably from inside the
// Apps Script iframe, so the periodic save is what bounds how much progress a
// hard close loses.
const PROGRESS_SAVE_INTERVAL_MS = 20000;
// How long the first video of a player waits for the server's stored
// position when it comes from a saved list copy. A slower answer only means
// the copy's position: the video must not wait for a slow bridge call.
const FRESH_PROGRESS_WAIT_MS = 2500;

// How often the live position is checked for the mark-watched nudge (the dot
// on the watched toggle once the video is effectively finished). Purely local
// getCurrentTime polling — no request — so it can be much brisker than the
// progress save; same pattern as the chapter tracking.
const NUDGE_POLL_MS = 1000;

// Theater-toggle icons. Enabling theater mode shows a monitor/TV ("big screen,
// not fullscreen"); exiting shows arrows pointing inward (shrink back to the
// centered column). Inline SVG so they stay crisp and unambiguous.
const ICON_ENTER_THEATER =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>';
const ICON_EXIT_THEATER =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10 21 3"/><path d="M3 21l7-7"/></svg>';

// Fullscreen icons: classic expand corners to enter; inward corners on the
// in-video exit overlay.
const ICON_ENTER_FULLSCREEN =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
const ICON_EXIT_FULLSCREEN =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M16 3v3a2 2 0 0 0 2 2h3"/><path d="M8 21v-3a2 2 0 0 0-2-2H3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>';

// Action-bar icons. Each icon button also carries an aria-label and a title,
// so the icon never has to explain itself alone.
const ICON_PREVIOUS =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6l-8 6 8 6z"/><path d="M6 6v12"/></svg>';
const ICON_NEXT =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l8 6-8 6z"/><path d="M18 6v12"/></svg>';
const ICON_WATCHED =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/></svg>';
// Outline when the video is not saved, filled when it is: the fill carries the
// state for people who do not see the blue.
const ICON_WATCH_LATER =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z"/></svg>';
const ICON_WATCH_LATER_SAVED =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z"/></svg>';

export interface PlayerViewProps {
  queue: Video[];
  /** Name of the list the queue came from ("Watch Later", a playlist title),
   *  shown under the queue counter on wide screens. */
  queueLabel: string;
  startIndex: number;
  onBack: () => void;
  /** After a Watch Later removal from the player: can offer the feed dismiss,
   *  like the card toggle does (see src/ui/main.ts). */
  onWatchLaterRemoved: (video: Video, button: HTMLButtonElement) => void;
  /** Request navigation to another video in the queue (the router pushes history). */
  onNavigate: (videoId: string, index: number) => void;
}

// Handle the router holds onto a mounted player so it can drive it (back/forward,
// prev/next) without remounting the iframe.
export interface PlayerController {
  element: HTMLElement;
  hasVideo(videoId: string): boolean;
  /** Play a video already in the queue, without pushing history. */
  goToVideo(videoId: string): void;
  destroy(): void;
}

// The IFrame API script is loaded once for the whole app and shared by players.
let youTubeApiPromise: Promise<YouTubeNamespace> | null = null;

function loadYouTubeApi(): Promise<YouTubeNamespace> {
  if (youTubeApiPromise) return youTubeApiPromise;
  youTubeApiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    const win = window as unknown as {
      YT?: YouTubeNamespace;
      onYouTubeIframeAPIReady?: () => void;
    };
    if (win.YT && win.YT.Player) {
      resolve(win.YT);
      return;
    }
    win.onYouTubeIframeAPIReady = (): void =>
      resolve(win.YT as YouTubeNamespace);
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    // Forget the failed load, so the next video asks again.
    script.onerror = (): void => {
      script.remove();
      youTubeApiPromise = null;
      reject(new Error("The YouTube player did not load"));
    };
    document.head.appendChild(script);
  });
  return youTubeApiPromise;
}

export function PlayerView(props: PlayerViewProps): PlayerController {
  const { queue, queueLabel, onBack, onNavigate, onWatchLaterRemoved } = props;
  let currentIndex = Math.max(0, Math.min(props.startIndex, queue.length - 1));
  let player: YouTubePlayer | null = null;

  // The remembered playback speed (see src/ui/playerPreferences.ts), applied to
  // every video when it loads, and updated whenever the viewer changes it from
  // YouTube's controls.
  let playbackRate = readStoredPlaybackRate();

  // Chapters parsed from the description (see src/shared/chapters.ts). The strip
  // between the video and description highlights the chapter playing now, dims the
  // ones already passed, and auto-scrolls to keep the current one at the left. The
  // YouTube API fires no time events, so we poll getCurrentTime on an interval.
  let chapters: Chapter[] = [];
  let chapterCards: HTMLButtonElement[] = [];
  // The same chapters as rows of the Chapters tab, marked in step with the cards.
  let chapterRows: HTMLButtonElement[] = [];
  let currentChapterIndex = -1;
  let chapterTimer: number | null = null;

  // Resume progress: the playing position is persisted server-side (per user,
  // so it syncs across devices) on an interval, on pause, on prev/next, when
  // the page goes out of sight, and when the player unmounts; a finished video stores the PROGRESS_FINISHED
  // marker (full bar on cards, restart on replay). What qualifies as a
  // resumable position is decided by progressToStore
  // (src/shared/videoProgress.ts). lastSavedProgress dedupes the periodic
  // saves so a paused player stops writing. nudgeTimer drives the
  // mark-watched dot from the live position (see watchedNudge).
  let progressTimer: number | null = null;
  let lastSavedProgress = 0;
  let nudgeTimer: number | null = null;

  // Sponsor skip: the current video's segments (empty until the lookup answers,
  // and empty forever for a video nobody submitted), the starts of the segments
  // the viewer undid with the toast, and the poll timer that watches the
  // position. sponsorSegmentsVideoId says which video the list belongs to, so a
  // late answer for the previous video can never skip inside this one.
  let sponsorSegments: SponsorSegment[] = [];
  let ignoredSponsorStarts: number[] = [];
  let sponsorTimer: number | null = null;
  let sponsorSegmentsVideoId = "";
  // The one segments request for a video, in flight or settled. The skip and
  // the Info tab both await it, so opening the tab during the skip lookup
  // sends no second request. A failed request clears itself, so a later ask
  // tries again.
  let sponsorSegmentsRequest: {
    videoId: string;
    promise: Promise<SponsorSegment[]>;
  } | null = null;
  // The segment the last jump left behind. The player reports the old position
  // for a poll or two after a seek, so without this the same segment fires a
  // second jump and a second toast. Cleared as soon as a poll finds the
  // position outside every segment.
  let lastSkippedSponsorStart: number | null = null;
  // Set by destroy(). A sponsor lookup in flight when the viewer leaves the
  // player answers into a gone controller, and must not install a poll timer
  // that nothing can clear.
  let destroyed = false;
  // Bumped by every playAt. A load that waited on the server for a fresh
  // resume position must not start its video after a newer playAt.
  let latestPlayRequest = 0;
  // The YouTube player gets its methods only when onReady fires, so a video
  // asked for before that waits here (a quick tap on Next).
  let playerReady = false;
  let pendingLoad: { videoId: string; startSeconds: number } | null = null;
  // Whether the current video has started. Until then the player reports 0, or
  // still the previous video's time, and neither is this video's position.
  let currentVideoPlayed = false;

  // Keeps the screen on while the video plays; handleStateChange drives it.
  const screenWakeLock = createScreenWakeLockHolder();

  // Comment paging/sorting state. The description and comments live in two tabs;
  // the comments tab is unloaded until it is selected. activeTab persists across
  // videos in this session so, once opened, later videos load their comments
  // automatically. commentsLoaded tracks whether the current video's first page
  // has been fetched.
  let commentsOrder: CommentOrder = "relevance";
  let commentsToken = "";
  let commentsVideoId = "";
  let commentsLoading = false;
  // Bumped by every comments load and by every video change, so a late answer
  // for another video or another sort order paints nothing.
  let latestCommentsRequest = 0;
  let activeTab: PlayerTab = "description";
  let commentsLoaded = false;

  // Info tab state. The tab asks the server only when it opens, so a player
  // that never opens it sends no extra request. null means "on the wire".
  // infoSegments is "failed" when the bridge call itself failed. Each load and
  // each reset takes a new infoLoadToken, so a late answer from an older load
  // never paints over a newer state of the tab, even for the same video.
  let infoVideoId = "";
  let infoLoadToken = 0;
  // The stored position when the current video loaded. saveProgress rewrites
  // video.progressSeconds while the video plays, so the tab keeps its own copy.
  let resumedFromSeconds = 0;
  let infoLoaded = false;
  let infoSubmissions: DeArrowSubmissionsResult | null = null;
  let infoSegments: SponsorSegment[] | "failed" | null = null;

  const root = document.createElement("div");
  root.className = "player-view";

  const seenButton = document.createElement("button");
  seenButton.type = "button";
  seenButton.className = "player-seen";
  // "Watched" in both states: the pressed look and aria-pressed carry the
  // state, because the player's action bar has no room for "Mark watched".
  // Written once, never in updateSeenButton: that runs every second, and a
  // browser drops the click when the pressed element is replaced mid-press.
  seenButton.innerHTML = ICON_WATCHED + "<span>Watched</span>";
  // Toggles seen, like the card buttons: flip immediately and roll back +
  // toast if the request fails. See src/ui/optimistic.ts.
  seenButton.addEventListener("click", (): void => {
    const video = queue[currentIndex];
    if (!video) return;
    const target = !video.seen;
    // Marking watched drops the video from Watch Later server-side; mirror it
    // on the in-memory queue like the card toggle does. The player un-marks
    // with removeVideoSeen, which never re-adds, so it passes
    // restoresWatchLater: false — only the Watch Later screen's card toggle
    // restores the entry (see toggleSeen in src/ui/main.ts). The mirror lives
    // INSIDE apply/revert: the player's Watch Later button shows it, and the
    // Video object is shared with the kept feed page (ADR 0008), so a failed
    // call must put membership back or the cards show a stale flag. `wasSaved` is
    // membership as of this tap, so the revert restores that; an earlier tap
    // that has not settled yet makes it that tap's assumed value.
    const wasSaved = Boolean(video.inWatchLater);
    const savedAtTarget = watchLaterAfterSeenToggle({
      seenTarget: target,
      wasSaved,
      restoresWatchLater: false,
    });
    // Marking watched also drops the video from Watch Later.
    trackWatchLaterChange(video);
    optimistic({
      // Keyed on the video, not the button: one button serves the whole queue,
      // so a tap on the next video would otherwise supersede the previous
      // video's rollback and strand a stale flag on a shared Video (ADR 0008).
      key: video,
      apply: (): void => {
        video.seen = target;
        video.inWatchLater = savedAtTarget;
        updateSeenButton();
        updateWatchLaterButton();
      },
      revert: (): void => {
        video.seen = !target;
        // A card one screen away can have changed membership since this tap
        // applied. Roll back only while the value this tap wrote still stands.
        // The same guard sits in toggleSeen in src/ui/main.ts, which states what
        // a value comparison cannot tell apart.
        if (Boolean(video.inWatchLater) === savedAtTarget) {
          video.inWatchLater = wasSaved;
        }
        updateSeenButton();
        updateWatchLaterButton();
      },
      send: (): Promise<void> =>
        target ? markVideoSeen(video) : removeVideoSeen(video.videoId),
      failMessage: target
        ? "Couldn't mark as watched"
        : "Couldn't mark as not watched",
    });
  });

  // Watch Later toggle: the same optimistic flip as the card toggle, keyed on a
  // per-video token. The video is the key when one button serves a whole
  // queue, but the seen toggle above already keys on the video, and a Watch
  // Later tap must not take the rollback away from a seen tap still in flight.
  const watchLaterKeys: WeakMap<Video, object> = new WeakMap();
  const watchLaterButton = document.createElement("button");
  watchLaterButton.type = "button";
  watchLaterButton.className = "player-icon-button player-watch-later";
  watchLaterButton.setAttribute("aria-label", "Watch Later");
  watchLaterButton.addEventListener("click", (): void => {
    const video = queue[currentIndex];
    if (!video) return;
    const wasSaved = Boolean(video.inWatchLater);
    const target = !wasSaved;
    let key: object | undefined = watchLaterKeys.get(video);
    if (!key) {
      key = {};
      watchLaterKeys.set(video, key);
    }
    trackWatchLaterChange(video);
    optimistic({
      key,
      apply: (): void => {
        video.inWatchLater = target;
        updateWatchLaterButton();
      },
      revert: (): void => {
        // Only while the value this tap wrote still stands: a seen tap can
        // have changed membership since.
        if (Boolean(video.inWatchLater) === target) {
          video.inWatchLater = wasSaved;
        }
        updateWatchLaterButton();
      },
      send: (): Promise<void> =>
        target
          ? addToWatchLater(video.videoId)
          : removeFromWatchLater(video.videoId),
      failMessage: target
        ? "Couldn't add to Watch Later"
        : "Couldn't remove from Watch Later",
    });
    if (!target) onWatchLaterRemoved(video, watchLaterButton);
  });

  // Sponsor skip is a Settings preference (src/ui/settingsView.ts), read once
  // per player: the Settings note says it applies to the next video opened.
  const sponsorSkip = getBoolPreference(
    SPONSOR_SKIP_PREF,
    SPONSOR_SKIP_DEFAULT,
  );

  // Theater mode toggle. Hidden on mobile (where the player is already
  // full-width) via CSS; the class on the root drives the layout change.
  let theaterMode = getBoolPreference(THEATER_PREF, THEATER_DEFAULT);
  const theaterButton = document.createElement("button");
  theaterButton.type = "button";
  theaterButton.className = "player-icon-button player-theater";
  theaterButton.addEventListener("click", (): void => {
    theaterMode = !theaterMode;
    setBoolPreference(THEATER_PREF, theaterMode);
    updateTheater();
  });

  // Fullscreen on mobile must rotate the video to landscape like the native
  // YouTube app, and the real API for that is unavailable here: the Apps
  // Script wrapper serves this page in a sandboxed iframe without the
  // allow-orientation-lock token, so screen.orientation.lock() rejects with
  // SecurityError for us AND for YouTube's own player code nested inside.
  // The workaround is a fake rotation in CSS: fullscreen a wrapper WE own
  // (frame) and rotate the inner container (rotor) 90deg while the screen is
  // portrait — see ".player-frame:fullscreen .player-rotor" in index.html.
  // The browser's UA stylesheet forces "transform: none !important" on the
  // fullscreen element itself, which is why the rotated element must be a
  // child and why YouTube's own fullscreen button (which fullscreens the
  // iframe directly) can never rotate: where our button is available the
  // YouTube one is hidden via the fs=0 playerVar.
  const frame = document.createElement("div");
  frame.className = "player-frame";
  const rotor = document.createElement("div");
  rotor.className = "player-rotor";
  const mount = document.createElement("div");
  rotor.appendChild(mount);
  frame.appendChild(rotor);

  // iPhone Safari has no element fullscreen at all; there the YouTube button
  // stays (fs=1) and plays fullscreen in the native iOS presentation, and the
  // custom controls are hidden — the same behavior as before this feature.
  const supportsElementFullscreen =
    typeof frame.requestFullscreen === "function";

  function toggleFullscreen(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      frame.requestFullscreen().catch((): void => {});
    }
  }

  // Exit overlay inside the rotor, so it rotates with the video and sits at
  // the bottom-right of the landscape view (away from the embedded player's
  // top controls); the only always-visible way out on touch devices without a
  // hardware Esc key. Shown only while fullscreen (CSS).
  const fsExitButton = document.createElement("button");
  fsExitButton.type = "button";
  fsExitButton.className = "player-fs-exit";
  fsExitButton.innerHTML = ICON_EXIT_FULLSCREEN;
  fsExitButton.title = "Exit fullscreen";
  fsExitButton.setAttribute("aria-label", "Exit fullscreen");
  fsExitButton.addEventListener("click", toggleFullscreen);
  rotor.appendChild(fsExitButton);

  const fullscreenButton = document.createElement("button");
  fullscreenButton.type = "button";
  fullscreenButton.className = "player-icon-button player-fullscreen";
  fullscreenButton.innerHTML = ICON_ENTER_FULLSCREEN;
  fullscreenButton.title = "Fullscreen";
  fullscreenButton.setAttribute("aria-label", "Fullscreen");
  fullscreenButton.hidden = !supportsElementFullscreen;
  fullscreenButton.addEventListener("click", toggleFullscreen);

  // Also try the real thing on every fullscreen change: if Google ever adds
  // allow-orientation-lock to the wrapper's sandbox, the screen physically
  // rotates, the (orientation: portrait) media query stops matching, and the
  // CSS fake rotation steps aside on its own. Until then the lock call
  // rejects (SecurityError here; NotSupportedError on desktop; missing on
  // iOS) and is swallowed. Unlocking on exit hands rotation back to the
  // device setting.
  const onFullscreenChange = (): void => {
    const orientation = window.screen.orientation as unknown as
      OrientationLocker | undefined;
    if (!orientation) return;
    if (document.fullscreenElement) {
      if (typeof orientation.lock === "function") {
        orientation.lock("landscape").catch((): void => {});
      }
    } else if (typeof orientation.unlock === "function") {
      try {
        orientation.unlock();
      } catch {
        // never locked (or unsupported) — nothing to restore
      }
    }
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  // A locked phone or another app can freeze or drop the page with no further
  // event, so save the position as soon as the page goes out of sight.
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") saveProgress();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const title = document.createElement("h2");
  title.className = "player-title";

  // Channel and upload time under the title. No duration: the embedded
  // player already shows it.
  const meta = document.createElement("div");
  meta.className = "player-meta";
  // "13h ago" or "Yesterday at 18:40" hides the date, so the upload time is a
  // button: a tap shows the full date and time in a hint snackbar. Its title
  // holds the same text, so a hover (mouse) and a long press (touch, through
  // src/ui/longPressHint.ts) show it too.
  const uploadTime = document.createElement("button");
  uploadTime.type = "button";
  uploadTime.className = "player-upload-time";
  uploadTime.addEventListener("click", (): void => {
    if (uploadTime.title !== "") showHint(uploadTime.title);
  });

  // The channel name opens the channel on YouTube, in a new tab. Without a
  // stored channel id the name stays plain text.
  const channelLink = document.createElement("a");
  channelLink.className = "player-channel";
  channelLink.target = "_blank";
  channelLink.rel = "noopener";
  channelLink.title = "Open this channel on YouTube";

  const prevButton = document.createElement("button");
  prevButton.type = "button";
  prevButton.className = "player-icon-button";
  prevButton.innerHTML = ICON_PREVIOUS;
  prevButton.setAttribute("aria-label", "Previous video");
  prevButton.title = "Previous video";
  prevButton.addEventListener("click", (): void =>
    requestNavigate(currentIndex - 1),
  );
  const nextButton = document.createElement("button");
  nextButton.type = "button";
  nextButton.className = "player-icon-button";
  nextButton.innerHTML = ICON_NEXT;
  nextButton.setAttribute("aria-label", "Next video");
  nextButton.title = "Next video";
  nextButton.addEventListener("click", (): void =>
    requestNavigate(currentIndex + 1),
  );

  // Where this video sits in its list ("3 / 24") and which list it is. The CSS
  // shows it on wide screens only: a phone has no room left in the action bar.
  const queueInfo = document.createElement("div");
  queueInfo.className = "player-queue-info";
  const queueCount = document.createElement("span");
  queueCount.className = "player-queue-count";
  const queueName = document.createElement("span");
  queueName.className = "player-queue-name";
  queueName.textContent = queueLabel;
  queueName.title = queueLabel;
  queueName.hidden = queueLabel === "";
  queueInfo.append(queueCount, queueName);

  // One action bar, three groups spread across the row: what you do with this
  // video, moving through the list, and how the video is shown.
  const actions = document.createElement("div");
  actions.className = "player-actions";
  const videoGroup = document.createElement("div");
  videoGroup.className = "player-actions-group";
  videoGroup.append(seenButton, watchLaterButton);
  const listGroup = document.createElement("div");
  listGroup.className = "player-actions-group";
  listGroup.append(prevButton, queueInfo, nextButton);
  const viewGroup = document.createElement("div");
  viewGroup.className = "player-actions-group";
  viewGroup.append(theaterButton, fullscreenButton);
  actions.append(videoGroup, listGroup, viewGroup);

  // The title, the meta line and the action bar sit in one bar, so theater
  // mode can lay them out as one row: the title on the left, the actions on
  // the right, all under the video in one screen height.
  const heading = document.createElement("div");
  heading.className = "player-heading";
  heading.append(title, meta);
  const bar = document.createElement("div");
  bar.className = "player-bar";
  bar.append(heading, actions);

  // Chapter strip: a horizontally scrollable row of the description's chapters,
  // sitting above the tabs so it stays visible on both the Description and
  // Comments tabs — the chapter list is always highly relevant to playback.
  // Hidden unless the description actually has a chapter list, and on a wide
  // screen, where the chapter column beside the tabs takes its place.
  const chaptersSection = document.createElement("div");
  chaptersSection.className = "player-chapters";
  chaptersSection.hidden = true;
  const chaptersHeading = document.createElement("div");
  chaptersHeading.className = "player-chapters-heading";
  chaptersHeading.textContent = "Chapters";
  const chaptersTrack = document.createElement("div");
  chaptersTrack.className = "player-chapters-track";
  chaptersSection.append(chaptersHeading, chaptersTrack);

  // The description sits in its own card so it reads as a distinct block.
  const descCard = document.createElement("div");
  descCard.className = "player-card player-desc-card";
  const description = document.createElement("p");
  description.className = "player-desc";
  descCard.appendChild(description);

  // The description and comments live in two tabs so only one shows at a time.
  // The comments tab's body is loaded only when the tab is first selected, so
  // playing a video does not fetch comments unless wanted; activeTab persists
  // across videos in this player, so once Comments is opened later videos load
  // their comments automatically.
  const tabStrip = document.createElement("div");
  tabStrip.className = "player-tab-strip";
  tabStrip.setAttribute("role", "tablist");

  const descTab = document.createElement("button");
  descTab.type = "button";
  descTab.className = "player-tab";
  descTab.setAttribute("role", "tab");
  descTab.textContent = "Description";
  descTab.addEventListener("click", (): void => setActiveTab("description"));

  // Shown only when the description has chapters (renderChapters).
  const chaptersTab = document.createElement("button");
  chaptersTab.type = "button";
  chaptersTab.className = "player-tab";
  chaptersTab.setAttribute("role", "tab");
  chaptersTab.textContent = "Chapters";
  chaptersTab.hidden = true;
  chaptersTab.addEventListener("click", (): void => setActiveTab("chapters"));

  const commentsTab = document.createElement("button");
  commentsTab.type = "button";
  commentsTab.className = "player-tab";
  commentsTab.setAttribute("role", "tab");
  commentsTab.textContent = "Comments";
  commentsTab.addEventListener("click", (): void => setActiveTab("comments"));

  const infoTab = document.createElement("button");
  infoTab.type = "button";
  infoTab.className = "player-tab";
  infoTab.setAttribute("role", "tab");
  infoTab.textContent = "Info";
  infoTab.addEventListener("click", (): void => setActiveTab("info"));

  tabStrip.append(descTab, chaptersTab, commentsTab, infoTab);

  // Description tab panel: holds the description card.
  const descPanel = document.createElement("div");
  descPanel.className = "player-tab-panel";
  descPanel.setAttribute("role", "tabpanel");
  descPanel.appendChild(descCard);

  // Chapters tab panel: every chapter as a row with its full title, which the
  // one-line cards of the strip above cut short.
  const chaptersPanel = document.createElement("div");
  chaptersPanel.className = "player-tab-panel chapter-list";
  chaptersPanel.setAttribute("role", "tabpanel");

  // Comments tab panel: the sort order is part of this panel's contents (it
  // only applies to comments), sitting above the comment list.
  const commentsPanel = document.createElement("div");
  commentsPanel.className = "player-tab-panel player-card comments-card";
  commentsPanel.setAttribute("role", "tabpanel");

  const commentsControls = document.createElement("div");
  commentsControls.className = "comments-controls";

  const commentsSort = document.createElement("label");
  commentsSort.className = "comments-sort";
  const orderSelect = document.createElement("select");
  orderSelect.className = "sort-select";
  for (const option of [
    { value: "relevance", label: "Top" },
    { value: "time", label: "New" },
  ]) {
    const element = document.createElement("option");
    element.value = option.value;
    element.textContent = option.label;
    orderSelect.appendChild(element);
  }
  orderSelect.addEventListener("change", (): void => {
    commentsOrder = orderSelect.value as CommentOrder;
    if (commentsVideoId) loadComments(commentsVideoId);
  });
  commentsSort.append(document.createTextNode("Sort "), orderSelect);
  commentsControls.appendChild(commentsSort);

  const comments = document.createElement("div");
  comments.className = "player-comments";

  const showMoreButton = document.createElement("button");
  showMoreButton.type = "button";
  showMoreButton.className = "show-more";
  showMoreButton.textContent = "Show more comments";
  showMoreButton.hidden = true;
  showMoreButton.addEventListener("click", (): void => {
    if (commentsVideoId) void fetchCommentsPage(commentsVideoId, false);
  });

  commentsPanel.append(commentsControls, comments, showMoreButton);

  // Info tab panel: the facts, titles, and sponsor segments of the video. It
  // shows why a video keeps its YouTube title, because most videos have no
  // DeArrow title and the switch then seems broken.
  const infoPanel = document.createElement("div");
  infoPanel.className = "player-tab-panel player-card info-card";
  infoPanel.setAttribute("role", "tabpanel");

  const endCard = document.createElement("div");
  endCard.className = "player-end-card";
  endCard.hidden = true;

  // On a wide screen the details split into two columns: the tabs on the
  // left, and the chapter rows always on show on the right. The strip and
  // the Chapters tab then repeat that column, so updateTabsUi hides them.
  const detailsMain = document.createElement("div");
  detailsMain.className = "player-details-main";
  detailsMain.append(tabStrip, descPanel, commentsPanel, infoPanel);
  const sideHeading = document.createElement("div");
  sideHeading.className = "player-chapters-heading player-details-side-heading";
  sideHeading.textContent = "Chapters";
  const detailsSide = document.createElement("div");
  detailsSide.className = "player-details-side";
  detailsSide.append(sideHeading); // updateTabsUi places chaptersPanel.
  const details = document.createElement("div");
  details.className = "player-details";
  details.append(detailsMain, detailsSide);

  // The breakpoint lives here only: updateTabsUi sets the split class, and
  // the stylesheet lays out that class without a media query of its own.
  const wideQuery: MediaQueryList = window.matchMedia(WIDE_DETAILS_QUERY);
  const onWideChange = (): void => updateTabsUi();
  wideQuery.addEventListener("change", onWideChange);

  root.append(frame, bar, chaptersSection, details, endCard);
  updateTabsUi();

  // Ask the router to navigate; it pushes history and calls goToVideo back.
  function requestNavigate(index: number): void {
    if (index < 0 || index >= queue.length) return;
    onNavigate(queue[index].videoId, index);
  }

  // Moves playback without touching the page. The sponsor skip uses this: the
  // viewer did not ask for the jump, so yanking the page to the top would be
  // wrong. Guarded like applyPlaybackRate because a poll can fire before the
  // player is ready.
  // Returns whether the seek ran, so the sponsor skip only commits its state
  // once the jump really happened.
  function seekSilently(seconds: number): boolean {
    if (!player) return false;
    try {
      player.seekTo(seconds, true);
      return true;
    } catch {
      return false; // player not ready yet
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    const action = playerShortcut({
      key: event.key,
      repeat: event.repeat,
      modifier: event.ctrlKey || event.altKey || event.metaKey,
      focus: focusKind(event.target),
    });
    if (action === null) return;
    event.preventDefault(); // Space and the arrows also scroll the page
    if (action === "next") requestNavigate(currentIndex + 1);
    else if (action === "previous") requestNavigate(currentIndex - 1);
    else if (player && playerReady) {
      if (action !== "playPause")
        seekSilently(
          jumpTarget(action, player.getCurrentTime(), player.getDuration()),
        );
      else if (player.getPlayerState() === PLAYER_STATE_PLAYING)
        player.pauseVideo();
      else player.playVideo();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  // Seeks the current video to a timestamp (clicked in a comment or description)
  // and scrolls back up so the player is visible.
  function seek(seconds: number): void {
    seekSilently(seconds);
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }

  // Rebuild the chapter strip for a video (or hide it when there are none).
  // `settled` is false only for the clear before a description loads: the
  // next video may have chapters too, so an open Chapters tab stays open
  // until the answer says otherwise.
  function renderChapters(list: Chapter[], settled: boolean = true): void {
    stopChapterTracking();
    chapters = list;
    chapterCards = [];
    chapterRows = [];
    currentChapterIndex = -1;
    chaptersTrack.innerHTML = "";
    chaptersPanel.replaceChildren();
    updateTabsUi();
    if (list.length === 0) {
      // A video without chapters cannot stay on an empty Chapters tab.
      if (settled && activeTab === "chapters") setActiveTab("description");
      return;
    }
    for (const chapter of list) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "chapter-card";
      const time = document.createElement("span");
      time.className = "chapter-time";
      time.textContent = chapter.timestampText;
      const label = document.createElement("span");
      label.className = "chapter-label";
      label.textContent = chapter.label;
      label.title = chapter.label;
      card.append(time, label);
      card.addEventListener("click", (): void => seek(chapter.seconds));
      chaptersTrack.appendChild(card);
      chapterCards.push(card);

      const row = document.createElement("button");
      row.type = "button";
      row.className = "chapter-row";
      const rowTime = document.createElement("span");
      rowTime.className = "chapter-row-time";
      rowTime.textContent = chapter.timestampText;
      const rowLabel = document.createElement("span");
      rowLabel.className = "chapter-row-label";
      rowLabel.textContent = chapter.label;
      // Shown only on the current row (CSS), so the list says which one plays.
      const playing = document.createElement("span");
      playing.className = "chapter-row-playing";
      playing.textContent = "Playing";
      row.append(rowTime, rowLabel, playing);
      row.addEventListener("click", (): void => seek(chapter.seconds));
      chaptersPanel.appendChild(row);
      chapterRows.push(row);
    }
    startChapterTracking();
  }

  function startChapterTracking(): void {
    stopChapterTracking();
    if (chapters.length === 0) return;
    chapterTimer = window.setInterval(updateCurrentChapter, 500);
    updateCurrentChapter();
  }

  function stopChapterTracking(): void {
    if (chapterTimer !== null) {
      window.clearInterval(chapterTimer);
      chapterTimer = null;
    }
  }

  // Finds the chapter that contains the current playback time (the last one whose
  // start is at or before now) and, when it changes, restyles and auto-scrolls.
  function updateCurrentChapter(): void {
    if (!player || chapters.length === 0) return;
    let now: number;
    try {
      now = player.getCurrentTime();
    } catch {
      return; // player not ready yet
    }
    if (typeof now !== "number" || Number.isNaN(now)) return;
    let index = -1;
    for (let i = 0; i < chapters.length; i++) {
      if (chapters[i].seconds <= now + 0.25) index = i;
      else break;
    }
    if (index === currentChapterIndex) return;
    currentChapterIndex = index;
    for (let i = 0; i < chapterCards.length; i++) {
      chapterCards[i].classList.toggle("current", i === index);
      chapterCards[i].classList.toggle("past", i < index);
    }
    for (let i = 0; i < chapterRows.length; i++) {
      chapterRows[i].classList.toggle("current", i === index);
      chapterRows[i].classList.toggle("past", i < index);
      if (i === index) chapterRows[i].setAttribute("aria-current", "true");
      else chapterRows[i].removeAttribute("aria-current");
    }
    const card = chapterCards[index];
    if (card) {
      // Keep the current chapter at the start of the track, which scrolls
      // horizontally only.
      chaptersTrack.scrollTo({
        left: Math.max(0, card.offsetLeft - 8),
        behavior: scrollBehavior(),
      });
    }
  }

  function updateChrome(): void {
    const video = queue[currentIndex];
    title.textContent = video ? displayTitle(video) : "";
    // Always written: the title element outlives each video in the queue.
    title.title = video ? originalTitleHint(video, title.textContent) : "";
    prevButton.disabled = currentIndex <= 0;
    nextButton.disabled = currentIndex >= queue.length - 1;
    queueCount.textContent = queuePosition(currentIndex, queue.length);
    queueInfo.hidden = queueCount.textContent === "";
    const channel: string = video ? video.channelTitle : "";
    // An announced video shows its scheduled start, not the RSS date, which
    // is the announcement and reads as if the video were out already.
    const shownTime: string = video
      ? (video.scheduledStartAt ?? video.publishedAt)
      : "";
    const uploaded: string = !video
      ? ""
      : video.scheduledStartAt !== undefined
        ? upcomingLabel(video.scheduledStartAt)
        : formatUploadTime(video.publishedAt);
    uploadTime.textContent = uploaded;
    uploadTime.title = video ? formatFullUploadTime(shownTime) : "";
    meta.replaceChildren();
    if (video && channel !== "" && video.channelId !== "") {
      channelLink.textContent = channel;
      channelLink.href =
        "https://www.youtube.com/channel/" +
        encodeURIComponent(video.channelId);
      meta.append(channelLink);
    } else meta.append(channel);
    if (channel !== "" && uploaded !== "") meta.append(" · ");
    if (uploaded !== "") meta.append(uploadTime);
    updateSeenButton();
    updateWatchLaterButton();
  }

  // "You should probably mark this watched": the stored position says the
  // video is effectively finished (the marker, kept when a finished video is
  // reopened — playback restarts at 0:00 but the store still says finished),
  // or the live playback position has crossed the same finished fraction.
  // The live check is what makes the nudge appear the moment the threshold
  // is crossed mid-watch, including on the end card.
  function watchedNudge(): boolean {
    const video = queue[currentIndex];
    if (!video || video.seen) return false;
    if (shouldSuggestWatched(video.progressSeconds, video.durationSeconds))
      return true;
    if (!player || !currentVideoPlayed) return false;
    try {
      return shouldSuggestWatched(
        player.getCurrentTime(),
        player.getDuration(),
      );
    } catch {
      return false; // player not ready yet
    }
  }

  // Same copy and pressed-toggle treatment as the card buttons (reflectSeen in
  // src/ui/main.ts), so the one control looks identical everywhere — including
  // the mark-watched nudge dot. Re-run by nudgeTimer so the dot tracks live
  // playback; every write below is idempotent.
  function updateSeenButton(): void {
    const video = queue[currentIndex];
    const seen = Boolean(video && video.seen);
    const nudge = watchedNudge();
    seenButton.classList.toggle("player-toggle--on", seen);
    seenButton.classList.toggle("toggle-nudge", nudge);
    seenButton.disabled = !video;
    seenButton.title = seen
      ? "Mark as not watched"
      : nudge
        ? "Mark as watched — you finished this video"
        : "Mark as watched";
    seenButton.setAttribute("aria-pressed", String(seen));
  }

  // Same treatment as the seen toggle: a pressed look, a filled icon, and a
  // title naming what a click does now.
  function updateWatchLaterButton(): void {
    const video = queue[currentIndex];
    const saved = Boolean(video && video.inWatchLater);
    watchLaterButton.innerHTML = saved
      ? ICON_WATCH_LATER_SAVED
      : ICON_WATCH_LATER;
    watchLaterButton.classList.toggle("player-toggle--on", saved);
    watchLaterButton.disabled = !video;
    watchLaterButton.title = saved
      ? "Remove from Watch Later"
      : "Save to Watch Later";
    watchLaterButton.setAttribute("aria-pressed", String(saved));
  }

  function updateTheater(): void {
    root.classList.toggle("player-view--theater", theaterMode);
    theaterButton.classList.toggle("active", theaterMode);
    theaterButton.innerHTML = theaterMode
      ? ICON_EXIT_THEATER
      : ICON_ENTER_THEATER;
    const label = theaterMode ? "Exit theater mode" : "Theater mode";
    theaterButton.title = label;
    theaterButton.setAttribute("aria-label", label);
    theaterButton.setAttribute("aria-pressed", String(theaterMode));
  }

  async function loadDescription(videoId: string): Promise<void> {
    description.replaceChildren(skeletonDescription());
    renderChapters([], false); // clear the previous video's chapters while loading
    try {
      const text = await getVideoDescription(videoId);
      if (destroyed) return; // renderChapters would start a timer nobody clears
      if (queue[currentIndex]?.videoId !== videoId) return; // video changed mid-load
      if (text) {
        appendTextWithTimestamps(description, text);
        renderChapters(parseChapters(text));
      } else {
        description.textContent = "(no description)";
        renderChapters([]);
      }
    } catch {
      if (destroyed || queue[currentIndex]?.videoId !== videoId) return;
      description.textContent = "(could not load description)";
      renderChapters([]);
    }
  }

  function updateTabsUi(): void {
    const tabs: [PlayerTab, HTMLButtonElement, HTMLElement][] = [
      ["description", descTab, descPanel],
      ["chapters", chaptersTab, chaptersPanel],
      ["comments", commentsTab, commentsPanel],
      ["info", infoTab, infoPanel],
    ];
    const split: boolean = wideQuery.matches && chapters.length > 0;
    // The wide layout has no Chapters tab, so an open one shows the
    // description there. activeTab keeps "chapters", so a narrower window
    // opens it again.
    const shown: PlayerTab =
      split && activeTab === "chapters" ? "description" : activeTab;
    for (const [tab, button, panel] of tabs) {
      button.setAttribute("aria-selected", String(shown === tab));
      panel.hidden = shown !== tab;
    }
    chaptersSection.hidden = split || chapters.length === 0;
    chaptersTab.hidden = split || chapters.length === 0;
    if (split) chaptersPanel.hidden = false;
    // One panel serves both layouts, so it moves to the column on show. Left
    // in the hidden side column, the narrow Chapters tab would open on nothing.
    const panelHome: HTMLElement = split ? detailsSide : detailsMain;
    if (chaptersPanel.parentElement !== panelHome) {
      if (split) detailsSide.appendChild(chaptersPanel);
      else descPanel.after(chaptersPanel);
    }
    detailsSide.hidden = !split;
    details.classList.toggle("player-details--split", split);
  }

  // Switches the visible tab. The comments and info bodies are fetched the
  // first time their tab is opened for the current video. The Info tab asks
  // again on a later open when its last load failed.
  function setActiveTab(tab: PlayerTab): void {
    activeTab = tab;
    updateTabsUi();
    if (tab === "comments" && commentsVideoId && !commentsLoaded)
      loadComments(commentsVideoId);
    if (tab === "info" && infoVideoId && !infoLoaded)
      void loadInfo(infoVideoId);
  }

  // Called on each video change: resets the info state and only fetches if the
  // Info tab is currently selected.
  function prepareInfo(videoId: string): void {
    infoVideoId = videoId;
    infoLoadToken += 1;
    infoLoaded = false;
    infoSubmissions = null;
    infoSegments = null;
    infoPanel.replaceChildren();
    if (activeTab === "info") void loadInfo(videoId);
  }

  async function loadInfo(videoId: string): Promise<void> {
    infoLoadToken += 1;
    const token = infoLoadToken;
    infoLoaded = true;
    renderInfo();
    // Use the segments that the skip already has, or its request in flight.
    // Else ask here: with the skip off, loadSponsorSegments asks for nothing,
    // but the tab still shows the segments.
    const segmentsRequest: Promise<SponsorSegment[] | "failed"> = (
      sponsorSegmentsVideoId === videoId
        ? Promise.resolve(sponsorSegments)
        : requestSponsorSegments(videoId)
    ).catch((): "failed" => "failed");
    const submissionsRequest: Promise<DeArrowSubmissionsResult> =
      getDeArrowSubmissions(videoId).catch((): DeArrowSubmissionsResult => ({
        status: "failed",
      }));
    const [segments, submissions] = await Promise.all([
      segmentsRequest,
      submissionsRequest,
    ]);
    if (destroyed) return; // the viewer left the player mid-load
    if (token !== infoLoadToken) return; // a newer load or a reset owns the tab
    if (queue[currentIndex]?.videoId !== videoId) return; // video changed mid-load
    infoSegments = segments;
    infoSubmissions = submissions;
    // After a failure, let the next open of the tab ask again, so a failure
    // note does not stay for the rest of the video.
    if (segments === "failed" || submissions.status === "failed")
      infoLoaded = false;
    renderInfo();
  }

  // Draws the Info tab from the current video and the loaded answers. DeArrow
  // text is crowd-submitted, so every value goes in through textContent.
  function renderInfo(): void {
    const video = queue[currentIndex];
    if (!video) {
      infoPanel.replaceChildren();
      return;
    }

    // A finished video starts from the top.
    const progress = resumedFromSeconds;
    const resume =
      progress === PROGRESS_FINISHED
        ? "the start (watched to the end before)"
        : progress > 0
          ? formatDuration(progress)
          : "the start";
    const videoSection = infoSection("Video", [
      ["Video id", video.videoId],
      [
        "Duration",
        video.durationSeconds
          ? formatDuration(video.durationSeconds)
          : INFO_EMPTY,
      ],
      ["Published", formatDate(video.publishedAt) || INFO_EMPTY],
      ["Resumed from", resume],
    ]);

    // No "title on show" row: the switch rows and the titles already say
    // which one is on show, and one more title made the section hard to scan.
    // Both case fix rows show even with that switch off, so the viewer
    // can see what the switch would change before turning it on.
    const useCommunity: boolean = communityTitlesOn();
    const titleSection = infoSection("Titles", [
      ["YouTube title", video.title],
      ["DeArrow title", video.communityTitle || INFO_EMPTY],
      ["DeArrow titles switch", useCommunity ? "on" : "off"],
      ["Case fix switch", titleCaseFixOn() ? "on" : "off"],
      ["Before case fix", pickDisplayTitle(video, useCommunity, false)],
      ["After case fix", pickDisplayTitle(video, useCommunity, true)],
    ]);
    titleSection.appendChild(infoHeading("DeArrow submissions", "h4"));
    if (infoSubmissions === null) {
      titleSection.appendChild(skeletonInfoRows());
    } else if (infoSubmissions.status === "failed") {
      titleSection.appendChild(infoNote("Could not load DeArrow submissions."));
    } else {
      const submissions = infoSubmissions.submissions;
      const choice = explainCommunityTitle(submissions);
      const blocks: HTMLElement[] = submissions.map(
        (submission, index): HTMLElement => {
          const facts = [
            submission.votes === null
              ? "votes unknown"
              : String(submission.votes) +
                (submission.votes === 1 ? " vote" : " votes"),
          ];
          if (submission.locked) facts.push("locked");
          if (submission.original) facts.push("YouTube title");
          if (index === choice.index) facts.push("chosen");
          return infoSubmission(submission.title, facts.join(" · "));
        },
      );
      if (blocks.length > 0) {
        const list = document.createElement("ul");
        list.className = "info-submissions";
        list.append(...blocks);
        titleSection.appendChild(list);
      }
      let outcome =
        choice.index >= 0
          ? "Chosen because " + TITLE_REASON_TEXT[choice.reason] + "."
          : "No DeArrow title, because " +
            TITLE_REASON_TEXT[choice.reason] +
            ".";
      if (choice.index >= 0 && !useCommunity)
        outcome +=
          " It is not on show, because the DeArrow titles switch is off.";
      titleSection.appendChild(infoNote(outcome));
      // The DeArrow title row comes from the list cache and this list from its
      // own cache entry, so the two can come from lookups at different times.
      // A refresh does not help: it reads the same list cache.
      if (communityTitleDisagrees(video.communityTitle, submissions))
        titleSection.appendChild(
          infoNote(
            "The list above and the DeArrow title row come from lookups at different times, so they disagree. Each one updates within 6 hours, when its cached copy expires.",
          ),
        );
    }

    const sponsorSection = infoSection("Sponsor segments", [
      ["Auto-skip", sponsorSkip ? "on" : "off"],
    ]);
    if (infoSegments === null) {
      sponsorSection.appendChild(skeletonInfoRows());
    } else if (infoSegments === "failed") {
      sponsorSection.appendChild(infoNote("Could not load sponsor segments."));
    } else if (infoSegments.length === 0) {
      sponsorSection.appendChild(infoNote("No sponsor segments."));
    } else {
      sponsorSection.appendChild(
        infoList(
          infoSegments.map((segment): [string, string] => [
            sponsorCategoryLabel(segment.category),
            formatDuration(segment.startSeconds) +
              " – " +
              formatDuration(segment.endSeconds),
          ]),
        ),
      );
    }

    infoPanel.replaceChildren(videoSection, titleSection, sponsorSection);
  }

  // Called on each video change: resets comment state and only fetches if the
  // Comments tab is currently selected.
  function prepareComments(videoId: string): void {
    commentsVideoId = videoId;
    commentsLoaded = false;
    commentsToken = "";
    latestCommentsRequest += 1;
    commentsLoading = false;
    comments.innerHTML = "";
    showMoreButton.hidden = true;
    if (activeTab === "comments") loadComments(videoId);
  }

  // Resets and loads the first page of comments for a video. Placeholder
  // comments fill the panel meanwhile so it keeps a realistic height —
  // switching to the Comments tab must not collapse the page to one line and
  // jump the scroll position.
  function loadComments(videoId: string): void {
    commentsVideoId = videoId;
    commentsLoaded = true;
    commentsToken = "";
    comments.replaceChildren(...skeletonComments(6));
    showMoreButton.hidden = true;
    void fetchCommentsPage(videoId, true);
  }

  async function fetchCommentsPage(
    videoId: string,
    first: boolean,
  ): Promise<void> {
    // Only "show more" waits its turn. A first page (another video, another
    // sort order) replaces whatever is still loading.
    if (!first && commentsLoading) return;
    commentsLoading = true;
    const request: number = (latestCommentsRequest += 1);
    const isStale = (): boolean =>
      destroyed || request !== latestCommentsRequest;
    showMoreButton.disabled = true;
    // First page: loadComments already filled the panel with placeholders.
    // Paging in more: keep the loaded comments and append placeholders below.
    const placeholders = first ? [] : skeletonComments(3);
    comments.append(...placeholders);
    try {
      const page = await getComments(videoId, commentsOrder, commentsToken);
      if (isStale()) return;
      if (first) comments.innerHTML = "";
      if (first && page.comments.length === 0) {
        comments.textContent = "No comments.";
      }
      for (const placeholder of placeholders) placeholder.remove();
      for (const comment of page.comments)
        comments.appendChild(renderComment(comment));
      commentsToken = page.nextPageToken;
      showMoreButton.hidden = commentsToken === "";
    } catch (error) {
      if (isStale()) return;
      if (!first) {
        // Keep the comments already on show; the button stays for a new try.
        showToast("Couldn't load more comments", {
          label: "Try again",
          onAction: (): void => {
            if (!isStale()) void fetchCommentsPage(videoId, false);
          },
        });
        return;
      }
      comments.textContent =
        "Could not load comments: " + (error as Error).message;
      showMoreButton.hidden = true;
      commentsLoaded = false; // the next open of the tab asks again
    } finally {
      for (const placeholder of placeholders) placeholder.remove();
      if (!isStale()) {
        commentsLoading = false;
        showMoreButton.disabled = false;
      }
    }
  }

  function renderComment(comment: VideoComment): HTMLElement {
    const item = document.createElement("div");
    item.className = "comment";

    const avatar = document.createElement("img");
    avatar.className = "comment-avatar";
    avatar.src = comment.authorImageUrl;
    avatar.alt = "";
    avatar.loading = "lazy";

    const body = document.createElement("div");
    body.className = "comment-body";

    const head = document.createElement("div");
    head.className = "comment-head";
    const author = document.createElement("span");
    author.className = "comment-author";
    author.textContent = comment.author;
    const time = document.createElement("span");
    time.className = "comment-time";
    time.textContent = formatRelativeTime(comment.publishedAt);
    head.append(author, time);

    const text = document.createElement("div");
    text.className = "comment-text";
    appendTextWithTimestamps(text, comment.text);

    const meta = document.createElement("div");
    meta.className = "comment-meta";
    meta.textContent = "👍 " + compactNumber(comment.likeCount);

    body.append(head, text, meta);
    item.append(avatar, body);
    return item;
  }

  // Fills an element with text, turning timestamps into buttons that seek and
  // URLs into links (both styled the same via `.ts-link`). A single pass over a
  // combined pattern keeps the two in document order; URLs match first so a
  // timestamp inside a URL is not double-matched.
  function appendTextWithTimestamps(
    container: HTMLElement,
    text: string,
  ): void {
    container.textContent = "";
    // Group 1: URL. Groups 2-4: an "M:SS" / "H:MM:SS" timestamp.
    const pattern = /(https?:\/\/\S+)|(\d{1,2}):([0-5]\d)(?::([0-5]\d))?/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const [whole, url, hoursOrMinutes, middle, maybeSeconds] = match;
      if (match.index > lastIndex) {
        container.appendChild(
          document.createTextNode(text.slice(lastIndex, match.index)),
        );
      }
      if (url !== undefined) {
        // Trailing punctuation is almost never part of the URL (e.g. a link at
        // the end of a sentence); split it back off as plain text.
        const trailing = url.match(/[.,;:!?)\]}'"]+$/);
        const href = trailing
          ? url.slice(0, url.length - trailing[0].length)
          : url;
        const link = document.createElement("a");
        link.className = "ts-link";
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = href;
        container.appendChild(link);
        if (trailing)
          container.appendChild(document.createTextNode(trailing[0]));
      } else {
        const seconds =
          maybeSeconds !== undefined
            ? Number(hoursOrMinutes) * 3600 +
              Number(middle) * 60 +
              Number(maybeSeconds)
            : Number(hoursOrMinutes) * 60 + Number(middle);
        const link = document.createElement("button");
        link.type = "button";
        link.className = "ts-link";
        link.textContent = whole;
        link.addEventListener("click", (): void => seek(seconds));
        container.appendChild(link);
      }
      lastIndex = match.index + whole.length;
    }
    if (lastIndex < text.length) {
      container.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function showEndCard(): void {
    endCard.innerHTML = "";
    const hasNext = currentIndex < queue.length - 1;

    const message = document.createElement("span");
    message.textContent = hasNext ? "Video finished." : "End of the list.";
    endCard.appendChild(message);

    if (hasNext) {
      const playNext = document.createElement("button");
      playNext.type = "button";
      playNext.textContent = "Play next";
      playNext.addEventListener("click", (): void =>
        requestNavigate(currentIndex + 1),
      );
      endCard.appendChild(playNext);
    }

    const back = document.createElement("button");
    back.type = "button";
    back.textContent = "Back to list";
    back.addEventListener("click", (): void => onBack());
    endCard.appendChild(back);

    endCard.hidden = false;
  }

  // Persists the current video's playback position if it changed since the
  // last save. Fire-and-forget on purpose: this is background bookkeeping with
  // no UI state to flip, so a failed save is dropped silently (the position
  // simply stays where the last successful save left it) rather than routed
  // through optimistic() — there is nothing to apply or roll back.
  //
  // Saves nothing before the video starts: the player reports 0 then, and 0
  // clears the stored position of a video that the viewer only opened.
  function saveProgress(): void {
    const video = queue[currentIndex];
    if (!video || !player || !currentVideoPlayed) return;
    let seconds: number;
    try {
      seconds = progressToStore(player.getCurrentTime(), player.getDuration());
    } catch {
      return; // player not ready yet
    }
    if (seconds === lastSavedProgress) return;
    lastSavedProgress = seconds;
    // Keep the in-memory queue in sync so revisiting this video in-session
    // (back/forward, prev) resumes at the newest position, not the flagged
    // one. The finished marker is kept — it drives the card's full bar.
    video.progressSeconds = seconds !== 0 ? seconds : undefined;
    // A video opened from a saved list copy: the fresh list that replaced the
    // copy takes the new position too (ADR 0011).
    carryLinkedPreviewTaps();
    // The kept feed page holds progressSeconds like the other flags, so this
    // save goes through the same drop rule as an optimistic() write.
    dropStaleFeedPage();
    saveVideoProgress(video.videoId, seconds).catch((): void => {});
  }

  function startProgressSaving(): void {
    if (progressTimer !== null) return;
    progressTimer = window.setInterval(saveProgress, PROGRESS_SAVE_INTERVAL_MS);
  }

  function stopProgressSaving(): void {
    if (progressTimer !== null) {
      window.clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  // Fetches the video's sponsor segments and starts the watch. Fire-and-forget
  // on purpose: playback already runs, and a slow or failed lookup must only
  // mean "skip nothing" (the server returns an empty list for every failure).
  async function loadSponsorSegments(videoId: string): Promise<void> {
    if (!sponsorSkip || destroyed) return;
    if (sponsorSegmentsVideoId === videoId) {
      startSponsorTracking(); // already looked up, empty list included
      return;
    }
    let segments: SponsorSegment[];
    try {
      segments = await requestSponsorSegments(videoId);
    } catch {
      return; // no segments: the video plays in full, as before this feature
    }
    if (destroyed) return; // the viewer left the player mid-load
    if (queue[currentIndex]?.videoId !== videoId) return; // video changed mid-load
    sponsorSegments = segments;
    sponsorSegmentsVideoId = videoId;
    startSponsorTracking();
  }

  // The shared segments request for a video (see sponsorSegmentsRequest).
  function requestSponsorSegments(videoId: string): Promise<SponsorSegment[]> {
    if (sponsorSegmentsRequest && sponsorSegmentsRequest.videoId === videoId)
      return sponsorSegmentsRequest.promise;
    const promise = getSponsorSegments(
      videoId,
      queue[currentIndex]?.durationSeconds,
    );
    sponsorSegmentsRequest = { videoId, promise };
    promise.catch((): void => {
      if (sponsorSegmentsRequest && sponsorSegmentsRequest.promise === promise)
        sponsorSegmentsRequest = null;
    });
    return promise;
  }

  // Jumps past the segment the position sits in, and offers one tap to take
  // the jump back: the data is community-submitted and sometimes wrong. Undo
  // returns to the segment start and drops that segment for the rest of this
  // video, so the same jump cannot happen twice.
  function checkSponsorSkip(): void {
    if (!sponsorSkip || !player || sponsorSegments.length === 0) return;
    let now: number;
    try {
      now = player.getCurrentTime();
    } catch {
      return; // player not ready yet
    }
    // A position the player cannot report is not a position outside every
    // segment, so return instead of clearing the last-jump guard below.
    if (typeof now !== "number" || Number.isNaN(now)) return;
    const decision = sponsorSkipDecision(
      sponsorSegments,
      now,
      ignoredSponsorStarts,
      lastSkippedSponsorStart,
    );
    const segment = decision.segment;
    if (!segment) {
      lastSkippedSponsorStart = decision.lastSkippedStartSeconds;
      return;
    }
    // Commit the memory and the toast only once the jump ran: a failed seek
    // leaves the viewer inside the sponsor, so the next poll must try again.
    if (!seekSilently(segment.endSeconds)) return;
    lastSkippedSponsorStart = decision.lastSkippedStartSeconds;
    const skipped = Math.round(segment.endSeconds - segment.startSeconds);
    const label = sponsorCategoryLabel(segment.category);
    // The toast can outlive its video (Next, Autoplay). Its segment then says
    // nothing about the video on show.
    const skippedIn: number = latestPlayRequest;
    showToast("Skipped " + label + " (" + String(skipped) + "s)", {
      label: "Undo",
      onAction: (): void => {
        if (skippedIn !== latestPlayRequest) return;
        ignoredSponsorStarts.push(segment.startSeconds);
        seekSilently(segment.startSeconds);
      },
    });
  }

  function startSponsorTracking(): void {
    if (sponsorTimer !== null || destroyed) return;
    if (!sponsorSkip || sponsorSegments.length === 0) return;
    sponsorTimer = window.setInterval(checkSponsorSkip, SPONSOR_POLL_MS);
    checkSponsorSkip();
  }

  function stopSponsorTracking(): void {
    if (sponsorTimer !== null) {
      window.clearInterval(sponsorTimer);
      sponsorTimer = null;
    }
  }

  function startNudgeTracking(): void {
    if (nudgeTimer !== null) return;
    nudgeTimer = window.setInterval(updateSeenButton, NUDGE_POLL_MS);
  }

  function stopNudgeTracking(): void {
    if (nudgeTimer !== null) {
      window.clearInterval(nudgeTimer);
      nudgeTimer = null;
    }
  }

  // Applies the remembered speed to the current video. Guarded because the
  // player throws if it is not ready yet; the rate persists across
  // loadVideoById on the same player, so this is belt-and-suspenders there.
  function applyPlaybackRate(): void {
    if (!player) return;
    try {
      player.setPlaybackRate(playbackRate);
    } catch {
      // player not ready yet
    }
  }

  // Applies the caption size from Settings (src/ui/playerPreferences.ts),
  // stepped for the player's height (captionSizeStep in
  // src/shared/captionSize.ts), so one choice fits every mode. The captions
  // module loads only once a video with captions starts, and loads again for
  // each video, so onApiChange calls this every time. A resize (theater mode,
  // fullscreen, a turned phone) calls it only when the step changes, because
  // a window drag fires many resizes. The read happens here, not at mount, so
  // a change in Settings reaches the next video. The call is undocumented: if
  // YouTube drops it, captions keep YouTube's own size, so a throw is ignored.
  let appliedCaptionStep: number | null = null;
  function applyCaptionSize(onlyIfChanged: boolean): void {
    if (!player) return;
    // clientHeight is the layout height, before the CSS rotation of the
    // fake landscape, which is the height YouTube scales its captions by.
    const step: number = captionSizeStep(
      readStoredCaptionSize(),
      rotor.clientHeight,
    );
    if (onlyIfChanged && step === appliedCaptionStep) return;
    // 100% is set too, not skipped: YouTube may remember an earlier step
    // inside its iframe, and only a new call replaces it.
    try {
      player.setOption("captions", "fontSize", step);
      appliedCaptionStep = step;
    } catch {
      // captions module not loaded, or the call no longer exists
    }
  }
  const captionResizeObserver: ResizeObserver = new ResizeObserver((): void =>
    applyCaptionSize(true),
  );
  captionResizeObserver.observe(rotor);

  // The viewer changed speed from YouTube's own controls: remember it (per
  // device) so the next video — and the next visit — starts at this rate.
  // event.data is the new rate; ignore anything nonsensical.
  function handlePlaybackRateChange(event: YouTubePlayerEvent): void {
    const rate = event.data;
    if (!Number.isFinite(rate) || rate <= 0) return;
    playbackRate = rate;
    storePlaybackRate(rate);
  }

  function handleStateChange(event: YouTubePlayerEvent): void {
    // Buffering and cueing leave the lock as it was: a stall mid-video must not
    // let the screen dim.
    if (event.data === PLAYER_STATE_PLAYING) {
      currentVideoPlayed = true;
      screenWakeLock.setWanted(true);
      endCard.hidden = true; // replayed from YouTube's own controls
    }
    if (
      event.data === PLAYER_STATE_PAUSED ||
      event.data === PLAYER_STATE_ENDED
    ) {
      screenWakeLock.setWanted(false);
    }
    // Pausing often means that the user is about to leave, so capture the
    // position right away. Ending
    // saves too: progressToStore maps the final position to 0, clearing the
    // stored progress so a finished video restarts from the top.
    if (
      event.data === PLAYER_STATE_PAUSED ||
      event.data === PLAYER_STATE_ENDED
    ) {
      saveProgress();
    }
    if (event.data !== PLAYER_STATE_ENDED) return;
    // The Settings switch (AUTOPLAY_PREF), read when it is needed.
    if (
      getBoolPreference(AUTOPLAY_PREF, AUTOPLAY_DEFAULT) &&
      currentIndex < queue.length - 1
    ) {
      requestNavigate(currentIndex + 1);
    } else {
      showEndCard();
    }
  }

  // Switches to the video asked for while the player was starting, then applies
  // the remembered speed.
  function handleReady(): void {
    playerReady = true;
    if (player && pendingLoad)
      player.loadVideoById(pendingLoad.videoId, pendingLoad.startSeconds);
    pendingLoad = null;
    applyPlaybackRate();
  }

  // Pure playback: load and show the video at index. Does not touch history.
  async function playAt(index: number): Promise<void> {
    if (index < 0 || index >= queue.length) return;
    saveProgress(); // capture the outgoing video's position before switching
    currentIndex = index;
    currentVideoPlayed = false;
    const playRequest: number = (latestPlayRequest += 1);
    const video = queue[currentIndex];
    // A video from a saved list copy carries a position that can be days
    // old, so the server's stored one decides where it resumes (ADR 0011).
    // Asked now, so it travels while the YouTube API loads.
    const freshStored: Promise<number> | null = isPreviewVideo(video)
      ? settleWithin(
          getVideoProgress(video.videoId),
          FRESH_PROGRESS_WAIT_MS,
          video.progressSeconds ?? 0,
        )
      : null;
    // Resume where a previous session (any device) left off.
    let stored = video.progressSeconds ?? 0;
    lastSavedProgress = stored;
    resumedFromSeconds = stored;
    endCard.hidden = true;
    updateChrome();
    void loadDescription(video.videoId);
    prepareComments(video.videoId);
    // Each video starts from a clean sponsor state: the previous video's
    // segments and its undone jumps must never apply here. The skip lookup
    // starts before prepareInfo, so an open Info tab awaits the same request.
    stopSponsorTracking();
    sponsorSegments = [];
    sponsorSegmentsVideoId = "";
    sponsorSegmentsRequest = null;
    ignoredSponsorStarts = [];
    lastSkippedSponsorStart = null;
    void loadSponsorSegments(video.videoId);
    prepareInfo(video.videoId);

    let api: YouTubeNamespace;
    try {
      api = await loadYouTubeApi();
    } catch {
      if (!destroyed && playRequest === latestPlayRequest)
        showToast("Couldn't load the YouTube player");
      return;
    }
    // With no player yet, nothing plays, so the first video can wait for the
    // server's position and start in the right place. A later video does
    // not wait: the outgoing one still plays, and its progress save would
    // land on the new video. correctStaleResume moves that one instead.
    const waited: number | null =
      !player && freshStored ? await freshStored : null;
    // The viewer left the player mid-load. destroy() already cleared every
    // timer, so a player built here would restart them with nothing left to
    // clear them, and the leaked interval keeps saving progress forever.
    if (destroyed) return;
    // A later prev/next started its own load while this one waited.
    if (playRequest !== latestPlayRequest) return;
    if (waited !== null) {
      takeServerProgress(video, waited);
      stored = waited;
    }
    const resumeAt: number = resumeStartSeconds(stored);
    if (!player) {
      player = new api.Player(mount, {
        videoId: video.videoId,
        // fs: hide YouTube's fullscreen button when the custom one is shown —
        // it fullscreens the iframe directly, which can never fake-rotate
        // (see the frame/rotor comment above); keep it where element
        // fullscreen is unavailable (iPhone) so fullscreen stays possible.
        playerVars: {
          rel: 0,
          controls: 1,
          autoplay: 1,
          start: resumeAt,
          fs: supportsElementFullscreen ? 0 : 1,
        },
        events: {
          onReady: handleReady,
          onStateChange: handleStateChange,
          onPlaybackRateChange: handlePlaybackRateChange,
          onApiChange: (): void => applyCaptionSize(false),
        },
      });
    } else if (playerReady) {
      player.loadVideoById(video.videoId, resumeAt);
      applyPlaybackRate();
    } else {
      pendingLoad = { videoId: video.videoId, startSeconds: resumeAt };
    }
    startProgressSaving();
    startNudgeTracking();
    if (freshStored && waited === null)
      void correctStaleResume(video, playRequest, resumeAt, freshStored);
  }

  // Puts the server's stored position on the video, as if the list had
  // loaded it, and lets the fresh list that replaced the copy follow.
  function takeServerProgress(video: Video, serverStored: number): void {
    video.progressSeconds = serverStored !== 0 ? serverStored : undefined;
    lastSavedProgress = serverStored;
    resumedFromSeconds = serverStored;
    carryLinkedPreviewTaps();
    updateSeenButton();
  }

  // A video from a saved copy that started without waiting (prev/next): seek
  // to the server's position once it arrives, unless the viewer already moved
  // (staleResumeCorrection holds the rule). Best-effort: a player that is
  // not ready to report its time keeps the copy's position.
  async function correctStaleResume(
    video: Video,
    playRequest: number,
    startedAt: number,
    freshStored: Promise<number>,
  ): Promise<void> {
    const serverStored: number = await freshStored;
    if (destroyed || playRequest !== latestPlayRequest || !player) return;
    let current: number;
    try {
      current = player.getCurrentTime();
    } catch {
      return; // player not ready yet
    }
    const target: number | null = staleResumeCorrection(
      startedAt,
      serverStored,
      current,
    );
    if (target === null) return;
    takeServerProgress(video, serverStored);
    seekSilently(target);
  }

  updateTheater();
  void playAt(currentIndex);

  return {
    element: root,
    hasVideo: (videoId: string): boolean =>
      queue.some((video) => video.videoId === videoId),
    goToVideo: (videoId: string): void => {
      const index = queue.findIndex((video) => video.videoId === videoId);
      if (index >= 0) void playAt(index);
    },
    destroy: (): void => {
      destroyed = true;
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("keydown", onKeyDown);
      captionResizeObserver.disconnect();
      wideQuery.removeEventListener("change", onWideChange);
      screenWakeLock.release();
      stopChapterTracking();
      stopProgressSaving();
      stopNudgeTracking();
      stopSponsorTracking();
      saveProgress(); // leaving the player is the last chance to capture it
      if (player) {
        player.destroy();
        player = null;
      }
    },
  };
}

// One Info tab section: a heading above label and value rows.
function infoSection(heading: string, rows: [string, string][]): HTMLElement {
  const section = document.createElement("section");
  section.className = "info-section";
  section.append(infoHeading(heading, "h3"), infoList(rows));
  return section;
}

function infoHeading(text: string, tag: "h3" | "h4"): HTMLElement {
  const heading = document.createElement(tag);
  heading.className = "info-heading";
  heading.textContent = text;
  return heading;
}

function infoList(rows: [string, string][]): HTMLElement {
  const list = document.createElement("dl");
  list.className = "info-list";
  for (const [label, value] of rows) {
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.textContent = value;
    list.append(term, detail);
  }
  return list;
}

// One DeArrow submission: the title on its own line, the facts below it.
function infoSubmission(title: string, facts: string): HTMLElement {
  const item = document.createElement("li");
  const titleLine = document.createElement("div");
  titleLine.className = "info-submission-title";
  titleLine.textContent = title;
  const factsLine = document.createElement("div");
  factsLine.className = "info-submission-facts";
  factsLine.textContent = facts;
  item.append(titleLine, factsLine);
  return item;
}

function infoNote(text: string): HTMLElement {
  const note = document.createElement("p");
  note.className = "info-note";
  note.textContent = text;
  return note;
}

// Seconds-of-day relative time like "3 days ago". Falls back to a date string.
function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  try {
    const diffSeconds = Math.round((then - Date.now()) / 1000);
    const formatter = new Intl.RelativeTimeFormat(undefined, {
      numeric: "auto",
    });
    const units: [number, Intl.RelativeTimeFormatUnit][] = [
      [31557600, "year"],
      [2629800, "month"],
      [604800, "week"],
      [86400, "day"],
      [3600, "hour"],
      [60, "minute"],
      [1, "second"],
    ];
    for (const [secondsPerUnit, unit] of units) {
      if (Math.abs(diffSeconds) >= secondsPerUnit || unit === "second") {
        return formatter.format(Math.round(diffSeconds / secondsPerUnit), unit);
      }
    }
    return "";
  } catch {
    return new Date(iso).toLocaleDateString();
  }
}
