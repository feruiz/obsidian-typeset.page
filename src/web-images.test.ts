import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bytesToBase64,
  downloadFailureSummary,
  embedWebImages as embedWithList,
  findWebImages,
  maskNonContent,
  sniffImageMime,
  WEB_IMAGE_LIMITS,
  type DownloadBytes,
} from "./web-images";
import { MAX_IMAGE_B64_BYTES, MAX_IMAGE_FILE_BYTES, markdownSizes } from "./limits";

/** `embedWebImages` without its `embedded` list, which its own test checks. */
async function embedWebImages(...args: Parameters<typeof embedWithList>) {
  const { embedded: _embedded, ...rest } = await embedWithList(...args);
  return rest;
}

// The module uses `window.setTimeout` (the Obsidian review asks for it); the
// tests run in Node, where the timers live on the global object.
beforeAll(() => {
  vi.stubGlobal("window", globalThis);
});

afterEach(() => {
  vi.useRealTimers();
});

const enc = (s: string) => new TextEncoder().encode(s);
const bytes = (...b: number[]) => new Uint8Array(b);

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16);
const GIF = enc("GIF89a\x01\x00\x01\x00");
const WEBP = enc("RIFF\x10\x00\x00\x00WEBPVP8 ");
const SVG = enc('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
const HTML = enc("<!DOCTYPE html><html><body>Not found</body></html>");

const PNG_URI = `data:image/png;base64,${bytesToBase64(PNG)}`;
/** What the server counts of it: the payload after `;base64,`. */
const PNG_PAYLOAD = bytesToBase64(PNG).length;

/** A downloader serving `files` (address → bytes); anything else is a 404. */
function serving(files: Record<string, Uint8Array>): DownloadBytes & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    const body = files[url];
    if (!body) throw new Error("HTTP 404");
    return body;
  };
  return Object.assign(fn, { calls });
}

describe("sniffImageMime", () => {
  it("recognizes the five image types by their bytes", () => {
    expect(sniffImageMime(PNG)).toBe("image/png");
    expect(sniffImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffImageMime(GIF)).toBe("image/gif");
    expect(sniffImageMime(enc("GIF87a\x01\x00"))).toBe("image/gif");
    expect(sniffImageMime(WEBP)).toBe("image/webp");
    expect(sniffImageMime(SVG)).toBe("image/svg+xml");
  });

  it("finds an SVG behind a BOM, an XML declaration, comments and a doctype", () => {
    const svg =
      '﻿  <?xml version="1.0"?>\n<!-- made by hand -->\n' +
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [ <!ENTITY a "b>"> ]>\n' +
      "<svg viewBox='0 0 1 1'></svg>";
    expect(sniffImageMime(enc(svg))).toBe("image/svg+xml");
  });

  it("refuses HTML pages, text and other files", () => {
    expect(sniffImageMime(HTML)).toBeNull();
    expect(sniffImageMime(enc("<html><svg></svg></html>"))).toBeNull();
    expect(sniffImageMime(enc("<svgfoo>"))).toBeNull();
    expect(sniffImageMime(enc('{"error":"nope"}'))).toBeNull();
    expect(sniffImageMime(enc("%PDF-1.7"))).toBeNull();
    expect(sniffImageMime(enc("RIFF\x10\x00\x00\x00WAVEfmt "))).toBeNull();
    expect(sniffImageMime(bytes())).toBeNull();
    expect(sniffImageMime(bytes(0x89, 0x50))).toBeNull();
  });
});

const urls = (md: string) => findWebImages(md).map((i) => i.url);

describe("web image destinations", () => {
  it("accepts http and https addresses only", () => {
    expect(urls("![](https://x.org/a.png)")).toEqual(["https://x.org/a.png"]);
    expect(urls("![](HTTP://x.org/a.png)")).toEqual(["http://x.org/a.png"]);
    expect(urls('![](https://x.org/a.png "Title")')).toEqual(["https://x.org/a.png"]);
    for (const local of ["a.png", "img/a.png", "data:image/png;base64,AAAA", "ftp://x.org/a.png", "file:///etc/passwd", "https://"]) {
      expect(urls(`![](${local})`), local).toEqual([]);
    }
  });

  it("reads balanced parentheses and angle brackets as CommonMark does", () => {
    expect(urls("![](https://upload.wikimedia.org/w/Foo_(bar).jpg) x")).toEqual([
      "https://upload.wikimedia.org/w/Foo_(bar).jpg",
    ]);
    expect(urls("(see ![](https://x.org/a_(1)_(2).png))")).toEqual(["https://x.org/a_(1)_(2).png"]);
    expect(urls("![](<https://x.org/a (1).png>)")).toEqual(["https://x.org/a%20(1).png"]);
    expect(urls('![](<https://x.org/a (1).png> "t")')).toEqual(["https://x.org/a%20(1).png"]);
    expect(urls("![](https://x.org/a\\(b.png)")).toEqual(["https://x.org/a(b.png"]);
    expect(urls("![](https://x.org/a(b.png)")).toEqual([]); // unbalanced: not an image
    expect(urls("![](https://x.org/a.png 'title' trailing)")).toEqual([]);
  });

  it("decodes character references in the address, as CommonMark does", () => {
    expect(urls("![](https://x.org/a.png?x=1&amp;y=2)")).toEqual(["https://x.org/a.png?x=1&y=2"]);
    expect(urls("![](https://x.org/a&#40;1&#x29;.png)")).toEqual(["https://x.org/a(1).png"]);
    expect(urls("![](https://x.org/a.png?q=&unknown;)")).toEqual(["https://x.org/a.png?q=&unknown;"]);
  });

  it("covers the whole image, title included, so the splice replaces all of it", () => {
    const md = '![a](https://x.org/F_(b).jpg "t") end';
    const [img] = findWebImages(md);
    expect(md.slice(img.start, img.end)).toBe('![a](https://x.org/F_(b).jpg "t")');
  });

  it("keeps an escaped bracket in the alt text", () => {
    const [img] = findWebImages("![a \\] b|300](https://x.org/a.png)");
    expect(img.alt).toBe("a \\] b|300");
  });
});

describe("findWebImages", () => {
  it("skips images inside code, comments and Obsidian comments", () => {
    const md = [
      "![a](https://x.org/1.png)",
      "`![b](https://x.org/2.png)` and ``![c](https://x.org/3.png)``",
      "```md",
      "![d](https://x.org/4.png)",
      "```",
      "~~~~",
      "![e](https://x.org/5.png)",
      "~~~~",
      "%% ![f](https://x.org/6.png) %%",
      "<!-- ![g](https://x.org/7.png) -->",
      "![h](https://x.org/8.png) ![local](a.png)",
    ].join("\n");
    expect(findWebImages(md).map((i) => i.alt)).toEqual(["a", "h"]);
  });

  it("skips indented code blocks but not list continuations", () => {
    const md = [
      "Paragraph",
      "",
      "    ![code](https://x.org/1.png)",
      "",
      "    ![still code](https://x.org/2.png)",
      "Back to text ![a](https://x.org/3.png)",
      "",
      "- item",
      "",
      "    ![continuation](https://x.org/4.png)",
      "",
      "1. step",
      "    ```",
      "    ![fenced in a list](https://x.org/5.png)",
      "    ```",
      "",
      "Not a list anymore",
      "",
      "\t![tab code](https://x.org/6.png)",
    ].join("\n");
    expect(findWebImages(md).map((i) => i.alt)).toEqual(["a", "continuation"]);
  });

  it("takes a line indented right after a heading or a break for code, as CommonMark does", () => {
    const md = [
      "# Heading",
      "    ![h](https://x.org/1.png)",
      "Setext",
      "------",
      "    ![s](https://x.org/2.png)",
      "***",
      "    ![t](https://x.org/3.png)",
      "Text",
      "    ![lazy](https://x.org/4.png)",
    ].join("\n");
    expect(findWebImages(md).map((i) => i.alt)).toEqual(["lazy"]);
  });

  it("does not take a line indented right under a paragraph for code", () => {
    expect(findWebImages("Text\n    ![lazy](https://x.org/1.png)").map((i) => i.alt)).toEqual(["lazy"]);
  });

  it("keeps a lone backtick literal", () => {
    expect(findWebImages("it`s ![a](https://x.org/1.png)").map((i) => i.alt)).toEqual(["a"]);
  });

  it("masks without moving anything", () => {
    const md = "a `b` c\n```\nd\n```\ne";
    expect(maskNonContent(md)).toHaveLength(md.length);
    expect(maskNonContent(md).split("\n")).toHaveLength(md.split("\n").length);
  });
});

describe("embedWebImages", () => {
  it("embeds an image as a data URI typed by its bytes", async () => {
    const download = serving({ "https://x.org/photo.jpg": PNG });
    const out = await embedWebImages("Antes ![foto](https://x.org/photo.jpg) depois", download);
    expect(out).toEqual({ markdown: `Antes ![foto](${PNG_URI}) depois`, failed: 0 });
  });

  it("keeps the size suffix of the alt text", async () => {
    const download = serving({ "https://x.org/a.png": PNG });
    const out = await embedWebImages("![|300](https://x.org/a.png) ![Logo|300x200](https://x.org/a.png)", download);
    expect(out.markdown).toBe(`![|300](${PNG_URI}) ![Logo|300x200](${PNG_URI})`);
  });

  it("leaves a 404, an HTML page and an empty body as written and counts them", async () => {
    const download = serving({
      "https://x.org/ok.png": PNG,
      "https://x.org/page.png": HTML,
      "https://x.org/empty.png": bytes(),
    });
    const md = "![ok](https://x.org/ok.png) ![gone](https://x.org/404.png) ![page](https://x.org/page.png) ![e](https://x.org/empty.png)";
    const out = await embedWebImages(md, download);
    expect(out.failed).toBe(3);
    expect(out.markdown).toBe(
      `![ok](${PNG_URI}) ![gone](https://x.org/404.png) ![page](https://x.org/page.png) ![e](https://x.org/empty.png)`
    );
  });

  it("passes the largest file that fits the budget to the downloader", async () => {
    const download = vi.fn<DownloadBytes>(async () => PNG);
    await embedWebImages("![](https://x.org/a.png)", download);
    const maxBytes = download.mock.calls[0][1].maxBytes;
    // A file of maxBytes still fits once base64'd (padded), one byte more doesn't.
    expect(Math.ceil(maxBytes / 3) * 4).toBeLessThanOrEqual(MAX_IMAGE_B64_BYTES);
    expect(Math.ceil((maxBytes + 3) / 3) * 4).toBeGreaterThan(MAX_IMAGE_B64_BYTES);
    expect(maxBytes).toBeGreaterThanOrEqual(MAX_IMAGE_FILE_BYTES);
  });

  it("refuses a file bigger than the budget", async () => {
    const big = new Uint8Array(200);
    big.set(PNG);
    const download = serving({ "https://x.org/big.png": big, "https://x.org/fits.png": PNG });
    const limits = { ...WEB_IMAGE_LIMITS, imageB64Budget: 100 };
    const out = await embedWebImages("![](https://x.org/big.png) ![](https://x.org/fits.png)", download, limits);
    expect(out).toEqual({ markdown: `![](https://x.org/big.png) ![](${PNG_URI})`, failed: 1 });
  });

  it("fills the budget in reading order, counting what the note already embeds", async () => {
    const vault = `![v](${PNG_URI})`;
    const download = serving({ "https://x.org/1.png": PNG, "https://x.org/2.png": PNG });
    // Room for the vault image and one more copy of it, not two.
    const limits = { ...WEB_IMAGE_LIMITS, imageB64Budget: PNG_PAYLOAD * 2 + 5 };
    const md = `${vault} ![](https://x.org/1.png) ![](https://x.org/2.png)`;
    const out = await embedWebImages(md, download, limits);
    expect(out).toEqual({ markdown: `${vault} ![](${PNG_URI}) ![](https://x.org/2.png)`, failed: 1 });
    expect(markdownSizes(out.markdown).imageBytes).toBeLessThanOrEqual(limits.imageB64Budget);
  });

  it("downloads nothing when the note's own images use up the budget", async () => {
    const download = vi.fn<DownloadBytes>(async () => PNG);
    const limits = { ...WEB_IMAGE_LIMITS, imageB64Budget: PNG_PAYLOAD };
    const md = `![v](${PNG_URI}) ![](https://x.org/1.png)`;
    await expect(embedWebImages(md, download, limits)).resolves.toEqual({ markdown: md, failed: 1 });
    expect(download).not.toHaveBeenCalled();
  });

  it("gives up on an image after the timeout and aborts its download", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const download: DownloadBytes = (url, options) => {
      if (url.endsWith("fast.png")) return Promise.resolve(PNG);
      signal = options.signal;
      return new Promise(() => {}); // never answers
    };
    const pending = embedWebImages("![](https://x.org/slow.png) ![](https://x.org/fast.png)", download);
    await vi.advanceTimersByTimeAsync(WEB_IMAGE_LIMITS.timeoutMs);
    const out = await pending;
    expect(out).toEqual({ markdown: `![](https://x.org/slow.png) ![](${PNG_URI})`, failed: 1 });
    expect(signal?.aborted).toBe(true);
  });

  it("downloads 20 addresses at most and leaves the rest as text", async () => {
    const files: Record<string, Uint8Array> = {};
    const lines: string[] = [];
    for (let i = 1; i <= 23; i++) {
      files[`https://x.org/${i}.png`] = PNG;
      lines.push(`![${i}](https://x.org/${i}.png)`);
    }
    const download = serving(files);
    const out = await embedWebImages(lines.join("\n"), download);
    expect(download.calls).toHaveLength(20);
    expect(out.failed).toBe(3);
    expect(out.markdown.split("\n").slice(20)).toEqual(lines.slice(20));
    expect(out.markdown.split("\n")[19]).toBe(`![20](${PNG_URI})`);
  });

  it("downloads each address once and fills every place it appears", async () => {
    const download = serving({ "https://x.org/a.png": PNG });
    const out = await embedWebImages("![1](https://x.org/a.png)\n![2](https://x.org/a.png)", download);
    expect(download.calls).toEqual(["https://x.org/a.png"]);
    expect(out.markdown).toBe(`![1](${PNG_URI})\n![2](${PNG_URI})`);
  });

  it("counts a failed address once per place it appears", async () => {
    const out = await embedWebImages("![](https://x.org/a.png) ![](https://x.org/a.png)", serving({}));
    expect(out.failed).toBe(2);
  });

  it("runs at most 4 downloads at once", async () => {
    let running = 0;
    let peak = 0;
    const download: DownloadBytes = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return PNG;
    };
    const md = Array.from({ length: 12 }, (_, i) => `![](https://x.org/${i}.png)`).join(" ");
    const out = await embedWebImages(md, download);
    expect(out.failed).toBe(0);
    expect(peak).toBe(WEB_IMAGE_LIMITS.maxParallel);
  });

  it("lets a timed-out download free its slot, keeping 8 connections open at most", async () => {
    vi.useFakeTimers();
    let running = 0;
    let peak = 0;
    const started: string[] = [];
    const download: DownloadBytes = (url) => {
      started.push(url);
      running++;
      peak = Math.max(peak, running);
      return new Promise(() => {}); // never settles, never aborts (requestUrl)
    };
    const md = Array.from({ length: 12 }, (_, i) => `![](https://x.org/${i}.png)`).join(" ");
    const pending = embedWebImages(md, download);
    let settled = false;
    void pending.then(() => (settled = true));
    // 0-3 time out at 10 s and keep running; 4-7 take their slots and time
    // out at 20 s; with 4 already in the background, their slots stay busy.
    await vi.advanceTimersByTimeAsync(WEB_IMAGE_LIMITS.deadlineMs - 1);
    expect(settled).toBe(false);
    expect(started).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ markdown: md, failed: 12 });
    expect(peak).toBe(2 * WEB_IMAGE_LIMITS.maxParallel);
  });

  it("four dead hosts first don't starve the other sixteen", async () => {
    vi.useFakeTimers();
    const download: DownloadBytes = (url) =>
      /\/[0-3]\.png$/.test(url) ? new Promise(() => {}) : Promise.resolve(PNG);
    const md = Array.from({ length: 20 }, (_, i) => `![](https://x.org/${i}.png)`).join("\n");
    const pending = embedWebImages(md, download);
    await vi.advanceTimersByTimeAsync(WEB_IMAGE_LIMITS.timeoutMs);
    const out = await pending;
    expect(out.failed).toBe(4);
    expect(out.markdown.split("\n").filter((l) => l.includes("data:"))).toHaveLength(16);
  });

  it("slow but working hosts all make it: 5 rounds of 8 s fit the deadline", async () => {
    vi.useFakeTimers();
    let peak = 0;
    let running = 0;
    const download: DownloadBytes = () => {
      running++;
      peak = Math.max(peak, running);
      return new Promise((resolve) =>
        setTimeout(() => {
          running--;
          resolve(PNG);
        }, 8_000)
      );
    };
    const md = Array.from({ length: 20 }, (_, i) => `![](https://x.org/${i}.png)`).join(" ");
    const pending = embedWebImages(md, download);
    await vi.advanceTimersByTimeAsync(5 * 8_000);
    const out = await pending;
    expect(out.failed).toBe(0);
    expect(peak).toBe(WEB_IMAGE_LIMITS.maxParallel);
  });

  it("returns once every image has an answer, without waiting for slow slots", async () => {
    vi.useFakeTimers();
    const download: DownloadBytes = (url) =>
      url.endsWith("0.png") ? new Promise(() => {}) : Promise.resolve(PNG);
    const md = "![](https://x.org/0.png) ![](https://x.org/1.png)";
    const pending = embedWebImages(md, download);
    await vi.advanceTimersByTimeAsync(WEB_IMAGE_LIMITS.timeoutMs);
    await expect(pending).resolves.toEqual({ markdown: `![](https://x.org/0.png) ![](${PNG_URI})`, failed: 1 });
  });

  it("does not call the downloader for a note without web images", async () => {
    const download = vi.fn<DownloadBytes>();
    const md = "![](a.png) ![](data:image/png;base64,AAAA) `![](https://x.org/a.png)`";
    await expect(embedWebImages(md, download)).resolves.toEqual({ markdown: md, failed: 0 });
    expect(download).not.toHaveBeenCalled();
  });

  it("keeps `$&` in the alt text as written", async () => {
    const download = serving({ "https://x.org/a.png": PNG });
    const out = await embedWebImages("![$& x](https://x.org/a.png)", download);
    expect(out.markdown).toBe(`![$& x](${PNG_URI})`);
  });
});

describe("embedded list", () => {
  it("lists each inlined web image once per place, by address, with its base64 size", async () => {
    const download = serving({ "https://x.org/a.png": PNG });
    const out = await embedWithList("![](https://x.org/a.png) ![](https://x.org/a.png) ![](https://x.org/b.png)", download);
    const size = bytesToBase64(PNG).length;
    expect(out.embedded).toEqual([
      { path: "https://x.org/a.png", base64Length: size },
      { path: "https://x.org/a.png", base64Length: size },
    ]);
    expect(out.failed).toBe(1);
  });
});

describe("downloadFailureSummary", () => {
  it("says how many images failed", () => {
    expect(downloadFailureSummary(0)).toBe("");
    expect(downloadFailureSummary(1)).toBe("1 image couldn't be downloaded.");
    expect(downloadFailureSummary(2)).toBe("2 images couldn't be downloaded.");
  });
});

describe("bytesToBase64", () => {
  it("encodes large inputs without overflowing the stack", () => {
    const big = new Uint8Array(1_000_000).fill(65);
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString("base64"));
  });
});
