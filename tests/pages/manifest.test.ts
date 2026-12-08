import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readRepoFile } from "../helpers/stylesheet";
import { WRAPPER_ORIGIN } from "../../src/shared/wrapperUrl";

// The installable wrapper (pages/) is static files with no build step. These
// checks pin the manifest and the <head> that Chrome and iOS read at install.

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}
interface Manifest {
  id: string;
  start_url: string;
  scope: string;
  icons: ManifestIcon[];
  shortcuts: { name: string; url: string; icons: ManifestIcon[] }[];
  share_target: unknown;
  [key: string]: unknown;
}

const pagesDir: string = fileURLToPath(
  new URL("../../pages/", import.meta.url),
);
const manifest: Manifest = JSON.parse(
  readRepoFile("pages/manifest.webmanifest"),
) as Manifest;
const manifestUrl: string = WRAPPER_ORIGIN + "/MyTube/manifest.webmanifest";
const wrapperHtml: string = readRepoFile("pages/index.html");

/** The width and height in a PNG file's IHDR header. */
function pngSize(relativePath: string): string {
  const bytes: Buffer = readFileSync(resolve(pagesDir, relativePath));
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
  return bytes.readUInt32BE(16) + "x" + bytes.readUInt32BE(20);
}

function expectIconFile(icon: ManifestIcon): void {
  expect(existsSync(resolve(pagesDir, icon.src)), icon.src).toBe(true);
  if (icon.type === "image/png") expect(pngSize(icon.src)).toBe(icon.sizes);
}

describe("the wrapper manifest", (): void => {
  it("keeps the identity Chrome derived from start_url before the manifest had an id", (): void => {
    // Chrome resolves `id` against the origin, not the manifest URL, so a
    // relative "./" would name a different app at the site root.
    const startUrl: URL = new URL(manifest.start_url, manifestUrl);
    expect(manifest.start_url).toBe("./");
    expect(new URL(manifest.id, WRAPPER_ORIGIN).href).toBe(
      startUrl.origin + startUrl.pathname,
    );
    expect(manifest.id).toBe("/MyTube/");
  });

  it("names the language and the text direction", (): void => {
    expect(manifest.lang).toBe("en");
    expect(manifest.dir).toBe("ltr");
  });

  it("points every icon at a file of the declared size", (): void => {
    const all: ManifestIcon[] = [
      ...manifest.icons,
      ...manifest.shortcuts.flatMap((shortcut) => shortcut.icons),
    ];
    for (const icon of all) expectIconFile(icon);
  });

  it("has maskable icons apart from the transparent-corner ones", (): void => {
    // The tile's red screen reaches past the 80% safe zone of an adaptive
    // icon, and its corners are transparent, so the plain icons stay "any".
    const maskable: string[] = manifest.icons
      .filter((icon) => icon.purpose === "maskable")
      .map((icon) => icon.sizes);
    expect(maskable).toEqual(["192x192", "512x512"]);
    for (const icon of manifest.icons)
      expect(icon.purpose === "any" || icon.purpose === "maskable").toBe(true);
  });

  it("offers an SVG icon that matches the app's own icon", (): void => {
    const svg: ManifestIcon | undefined = manifest.icons.find(
      (icon) => icon.type === "image/svg+xml",
    );
    expect(svg?.sizes).toBe("any");
    expect(readRepoFile("pages/" + svg?.src)).toBe(
      readRepoFile("src/ui/icon.svg"),
    );
  });

  it("offers a shortcut to each nav tab on a long press of the icon", (): void => {
    const icon = (name: string): ManifestIcon[] => [
      {
        src: "icons/shortcut-" + name + ".png",
        sizes: "96x96",
        type: "image/png",
        purpose: "any maskable",
      },
    ];
    expect(manifest.shortcuts).toEqual([
      { name: "Feed", url: "./?view=feed", icons: icon("feed") },
      {
        name: "Watch Later",
        url: "./?view=watchlater",
        icons: icon("watchlater"),
      },
      { name: "Playlists", url: "./?view=playlists", icons: icon("playlists") },
      { name: "History", url: "./?view=history", icons: icon("history") },
    ]);
  });

  it("puts MyTube in the share menu with a GET to the wrapper, which needs no service worker", (): void => {
    expect(manifest.share_target).toEqual({
      action: "./",
      method: "GET",
      params: { title: "title", text: "text", url: "url" },
    });
  });

  it("keeps the shortcuts and the share target inside the app's scope", (): void => {
    const scope: string = new URL(manifest.scope, manifestUrl).href;
    const urls: string[] = [
      ...manifest.shortcuts.map((shortcut) => shortcut.url),
      (manifest.share_target as { action: string }).action,
    ];
    for (const url of urls)
      expect(new URL(url, manifestUrl).href.startsWith(scope)).toBe(true);
  });
});

describe("the wrapper <head>", (): void => {
  /** The value of the first attribute named `name` on a tag matching `tag`. */
  function attributeOf(tag: RegExp, name: string): string | undefined {
    const element: string | undefined = wrapperHtml.match(tag)?.[0];
    return element?.match(new RegExp(name + '="([^"]*)"'))?.[1];
  }

  it("links a 180 px apple-touch-icon with no transparent corners", (): void => {
    const href: string | undefined = attributeOf(
      /<link[^>]*rel="apple-touch-icon"[^>]*>/,
      "href",
    );
    expect(href).toBeDefined();
    expect(pngSize(href as string)).toBe("180x180");
    expect(attributeOf(/<link[^>]*rel="apple-touch-icon"[^>]*>/, "sizes")).toBe(
      "180x180",
    );
  });

  it("links an SVG favicon and PNG favicons with their sizes", (): void => {
    expect(wrapperHtml).toMatch(
      /<link rel="icon" type="image\/svg\+xml" href="icon\.svg" \/>/,
    );
    for (const size of ["32x32", "192x192"]) {
      const tag: RegExp = new RegExp(
        '<link[^>]*rel="icon"[^>]*sizes="' + size + '"[^>]*>',
      );
      expect(pngSize(attributeOf(tag, "href") as string)).toBe(size);
    }
  });

  /** The content of the <meta> tag with this name, across line breaks. */
  function metaContent(name: string): string | undefined {
    return attributeOf(
      new RegExp('<meta\\s+name="' + name + '"[^>]*>'),
      "content",
    );
  }

  it("declares the dark color scheme the app uses", (): void => {
    expect(metaContent("color-scheme")).toBe("dark");
  });

  it("opens full screen from the iOS home screen, with the app's name", (): void => {
    expect(metaContent("mobile-web-app-capable")).toBe("yes");
    expect(metaContent("apple-mobile-web-app-capable")).toBe("yes");
    expect(metaContent("apple-mobile-web-app-title")).toBe("MyTube");
    // The body pads itself out of the safe areas, so the status bar can sit
    // over the page.
    expect(metaContent("apple-mobile-web-app-status-bar-style")).toBe(
      "black-translucent",
    );
  });

  it("carries the same description as the manifest", (): void => {
    expect(metaContent("description")).toBe(manifest.description);
  });
});

describe("the install docs", (): void => {
  it("tell an older install how to get the share target and the shortcuts", (): void => {
    const readme: string = readRepoFile("README.md");
    expect(readme).toMatch(/share target/i);
    expect(readme).toMatch(/reinstall/i);
    expect(readme).toMatch(/shortcuts/i);
  });
});
