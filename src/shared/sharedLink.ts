// Reads a YouTube link that another app shared to the installed MyTube.
//
// The wrapper's manifest (pages/manifest.webmanifest) declares a GET
// share_target, because MyTube has no service worker to take a POST. Android
// opens the wrapper with ?title=&text=&url=, and the wrapper passes its query
// string down to the app like any other URL. The YouTube app on Android puts
// the link in `text`, often after some words, so every param is searched.

export type LinkTarget =
  { kind: "video"; videoId: string } | { kind: "playlist"; playlistId: string };

/** What the launch params say about a share: no share at all, a share this
 *  app can open, or a share with no YouTube link in it. */
export type SharedLink = LinkTarget | { kind: "none" } | { kind: "unknown" };

const VIDEO_ID: RegExp = /^[A-Za-z0-9_-]{11}$/;
// Real playlist ids are long. The length check also turns away YouTube's
// private lists ("WL", "LL"), which the API cannot read (AGENTS.md gotchas).
const PLAYLIST_ID: RegExp = /^[A-Za-z0-9_-]{10,}$/;
const YOUTUBE_HOSTS: string[] = [
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
];
// The paths that carry the video id as their second segment.
const ID_PATH_PREFIXES: string[] = ["shorts", "live", "embed"];
const SHARE_PARAMS: string[] = ["url", "text", "title"];

function parseLink(link: string): URL | null {
  const withScheme: string = /^https?:/i.test(link) ? link : "https://" + link;
  try {
    return new URL(withScheme);
  } catch {
    return null;
  }
}

function videoTarget(videoId: string | null | undefined): LinkTarget | null {
  return videoId && VIDEO_ID.test(videoId) ? { kind: "video", videoId } : null;
}

/** The video or playlist that one link opens, or null for any other link. */
export function youTubeLinkTarget(link: string): LinkTarget | null {
  const url: URL | null = parseLink(link.trim());
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  const host: string = url.hostname.toLowerCase();
  const segments: string[] = url.pathname.split("/").filter(Boolean);
  if (host === "youtu.be") return videoTarget(segments[0]);
  if (!YOUTUBE_HOSTS.includes(host)) return null;
  if (segments[0] === "watch") return videoTarget(url.searchParams.get("v"));
  if (ID_PATH_PREFIXES.includes(segments[0])) return videoTarget(segments[1]);
  if (segments[0] === "playlist") {
    const playlistId: string | null = url.searchParams.get("list");
    return playlistId && PLAYLIST_ID.test(playlistId)
      ? { kind: "playlist", playlistId }
      : null;
  }
  return null;
}

/** Reads the share params the app opened with. A named screen (`view`) is
 *  never a share: the playlist screen uses `title` too. */
export function sharedLinkFromParams(params: {
  [key: string]: string;
}): SharedLink {
  if (params.view !== undefined) return { kind: "none" };
  const present: string[] = SHARE_PARAMS.filter(
    (key: string): boolean => params[key] !== undefined,
  );
  if (present.length === 0) return { kind: "none" };
  for (const key of present) {
    for (const word of params[key].split(/\s+/)) {
      const target: LinkTarget | null = word ? youTubeLinkTarget(word) : null;
      if (target) return target;
    }
  }
  return { kind: "unknown" };
}
