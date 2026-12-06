// Images a note links by web address (`![alt](https://…)`), downloaded on the
// person's device and inlined as data URIs before the note goes to the API.
//
// The rule this file exists for: THE SERVER NEVER DOWNLOADS ANYTHING. The
// engine refuses http(s) image URLs (core/src/images.rs); only the clients
// fetch, the Obsidian plugin with `requestUrl` and the site's converter with
// the browser's own network API. A server-side proxy would let anyone make our
// cloud function call internal or third-party addresses.
//
// Shared by both clients: web/src/lib/converter.ts imports this file directly,
// so it stays pure. No `obsidian` import, no Node API and no network call of
// its own: each client passes its downloader. Tests: web-images.test.ts.

import { type EmbeddedImage, MAX_IMAGE_B64_BYTES, markdownSizes } from "./limits";

/** Limits for one export. Defaults in `WEB_IMAGE_LIMITS`. */
export interface WebImageLimits {
  /** Longest wait for one image, in milliseconds. */
  timeoutMs: number;
  /** Longest wait for the whole download step; what has no answer by then fails. */
  deadlineMs: number;
  /**
   * Base64 payload the request may carry for all its images
   * (`MAX_IMAGE_B64_BYTES`, limits.ts: about 2 MB of files); web images fill
   * what the note's own data URIs leave, counted by `markdownSizes`.
   */
  imageB64Budget: number;
  /** Most distinct image addresses downloaded per note; the rest stay as text. */
  maxImages: number;
  /**
   * Most downloads being waited for at once. Requests past their timeout that
   * can't be aborted keep running; up to as many again may, so at most twice
   * this many connections are ever open.
   */
  maxParallel: number;
}

export const WEB_IMAGE_LIMITS: WebImageLimits = {
  timeoutMs: 10_000,
  // 20 images, 4 at a time, each answered or given up within 10 s: 50 s at
  // worst when every host is slow but working. The deadline only cuts in when
  // hung requests fill the slots kept for them.
  deadlineMs: 60_000,
  imageB64Budget: MAX_IMAGE_B64_BYTES,
  maxImages: 20,
  maxParallel: 4,
};

/**
 * Fetches one address and resolves to the response body, or rejects (network
 * error, blocked by the site, status other than 2xx, body over `maxBytes`).
 * `signal` fires when the time is up. A downloader that can't be aborted or
 * capped while it downloads (Obsidian's `requestUrl` can do neither) may
 * ignore both: the caller stops waiting at the timeout, counts the request
 * against the cap on requests still running (see `downloadAll`), and checks
 * the size once the body is in.
 */
export type DownloadBytes = (
  url: string,
  options: { signal: AbortSignal; maxBytes: number }
) => Promise<ArrayBuffer | Uint8Array>;

export interface WebImagesResult {
  markdown: string;
  /** Each web image inlined, once per place (path = its address), for `imagesTooLargeMessage`. */
  embedded: EmbeddedImage[];
  /** Images left as written: failed, refused, over a limit or over the budget. */
  failed: number;
}

/** A web image found in the Markdown, by position. */
export interface WebImage {
  start: number;
  end: number;
  alt: string;
  url: string;
}

/**
 * The image type of `bytes`, from their first bytes, never from the address or
 * a Content-Type header: PNG, JPEG, GIF, WebP or SVG. `null` for anything
 * else, such as the HTML page a broken link or a login wall sends back.
 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const starts = (sig: number[], at = 0) =>
    bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);

  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  // "GIF87a" / "GIF89a"
  if (starts([0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  // "RIFF" <size> "WEBP"
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (looksLikeSvg(bytes)) return "image/svg+xml";
  return null;
}

/**
 * SVG is text: after an optional BOM, whitespace, XML declaration, comments
 * and doctype, the first element must be `<svg`. An HTML page (`<!DOCTYPE
 * html><html>…`) fails here even though it is also markup.
 */
function looksLikeSvg(bytes: Uint8Array): boolean {
  let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096));
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let i = 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    const rest = text.slice(i, i + 9);
    let close = -1;
    if (rest.startsWith("<?")) {
      close = text.indexOf("?>", i);
      if (close >= 0) close += 2;
    } else if (rest.startsWith("<!--")) {
      close = text.indexOf("-->", i);
      if (close >= 0) close += 3;
    } else if (rest.toUpperCase().startsWith("<!DOCTYPE")) {
      // An internal subset (`[ … ]`) may hold `>`; skip past it first.
      const bracket = text.indexOf("[", i);
      const gt = text.indexOf(">", i);
      if (bracket >= 0 && bracket < gt) {
        const end = text.indexOf("]", bracket);
        close = end >= 0 ? text.indexOf(">", end) : -1;
      } else {
        close = gt;
      }
      if (close >= 0) close += 1;
    } else {
      return /^<svg[\s>/]/.test(text.slice(i, i + 5));
    }
    if (close < 0) return false;
    i = close;
  }
}

/**
 * Reads a link destination the way CommonMark does, from `i` (just after the
 * `(` of `![alt](`): `<…>` (spaces allowed) or a bare destination with
 * balanced parentheses (`…/Foo_(bar).jpg`), then an optional title and the
 * closing `)`. Backslash escapes are resolved. `null` if it isn't one.
 */
export function scanLinkDestination(text: string, i: number): { dest: string; end: number } | null {
  const skipSpace = (at: number) => {
    let newlines = 0;
    while (at < text.length && /\s/.test(text[at])) {
      if (text[at] === "\n" && ++newlines > 1) return -1;
      at++;
    }
    return at;
  };
  i = skipSpace(i);
  if (i < 0) return null;

  let dest = "";
  if (text[i] === "<") {
    i++;
    for (;;) {
      const c = text[i];
      if (c === undefined || c === "\n" || c === "<") return null;
      if (c === ">") break;
      if (c === "\\" && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1])) {
        dest += text[i + 1];
        i += 2;
        continue;
      }
      dest += c;
      i++;
    }
    i++;
  } else {
    let depth = 0;
    for (;;) {
      const c = text[i];
      if (c === undefined || /\s/.test(c) || c.charCodeAt(0) < 0x20) break;
      if (c === "\\" && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1])) {
        dest += text[i + 1];
        i += 2;
        continue;
      }
      if (c === "(") depth++;
      if (c === ")") {
        if (depth === 0) break;
        depth--;
      }
      dest += c;
      i++;
    }
    if (depth !== 0) return null;
  }

  // Optional title: "…", '…' or (…), separated by whitespace.
  const afterDest = i;
  i = skipSpace(i);
  if (i < 0) return null;
  const open = text[i];
  if (i > afterDest && (open === '"' || open === "'" || open === "(")) {
    const close = open === "(" ? ")" : open;
    i++;
    while (i < text.length && text[i] !== close) i += text[i] === "\\" ? 2 : 1;
    if (i >= text.length) return null;
    i = skipSpace(i + 1);
    if (i < 0) return null;
  }
  return text[i] === ")" ? { dest, end: i + 1 } : null;
}

/**
 * Character references in a destination, decoded as CommonMark does: the
 * numeric ones and the named ones a URL may hold (`&amp;` above all, as in
 * `?a=1&amp;b=2`). Other names stay as written.
 */
function decodeEntities(dest: string): string {
  const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return dest.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (whole, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref] ?? whole;
    const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });
}

/** The `http(s)://` address a destination names (normalized), or `null`. */
function webUrl(raw: string): string | null {
  const dest = decodeEntities(raw);
  if (!/^https?:\/\//i.test(dest)) return null;
  try {
    const url = new URL(dest);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Indentation width of a line, a tab counting as 4. */
function indentWidth(line: string): number {
  let width = 0;
  for (const c of line) {
    if (c === " ") width++;
    else if (c === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;

/**
 * Blanks out (same length, so positions hold) what Obsidian never displays as
 * an image: fenced and indented code blocks, inline code, `%%comments%%` and
 * `<!-- HTML comments -->`. An image written there is an example, not a
 * picture, and must not be fetched. A line indented under a list item is the
 * item's continuation, not code.
 */
export function maskNonContent(markdown: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  let out = "";
  let segment = "";
  let fence: { char: string; len: number } | null = null;
  let inList = false;
  let prevBlank = true; // the start of the note counts as a blank line
  // An indented code block can't interrupt a paragraph (CommonMark): it starts
  // only after a blank line or a block that ends on its own line (a heading, a
  // thematic break or setext underline, a closing fence).
  let afterBlock = true;
  let inIndentedCode = false;

  const flush = () => {
    out += maskInline(segment, blank);
    segment = "";
  };
  const masked = (line: string) => {
    flush();
    out += blank(line);
  };

  // Lines with their newline (no lookbehind split: iOS before 16.4 lacks it).
  for (const line of markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (fence) {
      masked(line);
      const m = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len) {
        fence = null;
        afterBlock = true;
      }
      continue;
    }
    const isBlank = line.trim() === "";
    if (isBlank) {
      segment += line;
      prevBlank = true;
      afterBlock = true;
      continue;
    }
    const indent = indentWidth(line);
    if (inIndentedCode && indent >= 4) {
      masked(line);
      continue;
    }
    inIndentedCode = false;

    // A fence may sit deeper inside a list item.
    const open = (inList ? /^\s*(`{3,}|~{3,})/ : /^ {0,3}(`{3,}|~{3,})/).exec(line);
    if (open && !(open[1][0] === "`" && line.slice(open[0].length).includes("`"))) {
      fence = { char: open[1][0], len: open[1].length };
      masked(line);
      prevBlank = false;
      afterBlock = false;
      continue;
    }
    if (indent >= 4 && afterBlock && !inList) {
      inIndentedCode = true;
      masked(line);
      continue;
    }
    const heading = /^ {0,3}#{1,6}(\s|$)/.test(line);
    if (LIST_ITEM.test(line) && !THEMATIC_BREAK.test(line.replace(/\r?\n$/, ""))) inList = true;
    else if (indent === 0 && (prevBlank || heading)) inList = false;
    segment += line;
    prevBlank = false;
    const text = line.replace(/\r?\n$/, "");
    afterBlock = heading || THEMATIC_BREAK.test(text) || SETEXT_UNDERLINE.test(text);
  }
  flush();
  return out;
}

/** Inline code, `%%…%%` and `<!--…-->` in text outside fenced blocks. */
function maskInline(text: string, blank: (s: string) => string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const tick = text.indexOf("`", i);
    const pct = text.indexOf("%%", i);
    const html = text.indexOf("<!--", i);
    const next = Math.min(...[tick, pct, html].map((n) => (n < 0 ? Infinity : n)));
    if (next === Infinity) break;

    let end = -1;
    if (next === tick) {
      let run = tick;
      while (text[run] === "`") run++;
      const len = run - tick;
      end = closingTicks(text, run, len);
      if (end < 0) {
        // No closing run of the same length: the backticks are literal.
        out += text.slice(i, run);
        i = run;
        continue;
      }
    } else if (next === pct) {
      const close = text.indexOf("%%", pct + 2);
      end = close < 0 ? text.length : close + 2;
    } else {
      const close = text.indexOf("-->", html + 4);
      end = close < 0 ? text.length : close + 3;
    }
    out += text.slice(i, next) + blank(text.slice(next, end));
    i = end;
  }
  return out + text.slice(i);
}

/** End of the next run of exactly `len` backticks at or after `from`, or -1. */
function closingTicks(text: string, from: number, len: number): number {
  let i = text.indexOf("`", from);
  while (i >= 0) {
    let run = i;
    while (text[run] === "`") run++;
    if (run - i === len) return run;
    i = text.indexOf("`", run);
  }
  return -1;
}

/**
 * Every `![alt](http(s)://…)` image a reader of the note would see, in order.
 * The destination is read as CommonMark reads it, so `…/Foo_(bar).jpg` and
 * `<https://x/a (1).png>` come through whole.
 */
export function findWebImages(markdown: string): WebImage[] {
  const masked = maskNonContent(markdown);
  const found: WebImage[] = [];
  const opener = /!\[((?:\\[\s\S]|[^\]\\])*)\]\(/g;
  let m: RegExpExecArray | null;
  while ((m = opener.exec(masked)) !== null) {
    const link = scanLinkDestination(masked, m.index + m[0].length);
    if (!link) continue;
    opener.lastIndex = link.end;
    const url = webUrl(link.dest);
    if (url === null) continue;
    found.push({ start: m.index, end: link.end, alt: m[1], url });
  }
  return found;
}

/** "2 images couldn't be downloaded." (empty for none). */
export function downloadFailureSummary(failed: number): string {
  if (failed <= 0) return "";
  return `${failed} ${failed === 1 ? "image" : "images"} couldn't be downloaded.`;
}

/** Base64 of `bytes`, in chunks so a large image doesn't overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(binary);
}

/**
 * Turns a downloaded body into a data URI, or `null` when it is empty, larger
 * than `maxBytes`, or not an image by its bytes.
 */
function toDataUri(body: ArrayBuffer | Uint8Array, maxBytes: number): string | null {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  if (bytes.length === 0 || bytes.length > maxBytes) return null;
  const mime = sniffImageMime(bytes);
  return mime ? `data:${mime};base64,${bytesToBase64(bytes)}` : null;
}

/**
 * Downloads `urls`, each as a data URI (or `null` when it fails, times out or
 * isn't an image). Never throws.
 *
 * At most `maxParallel` downloads are waited for at once. One that times out
 * gives its slot to the next address, so a few dead hosts don't starve the
 * rest; but `requestUrl` can't be aborted, so it keeps running. Up to
 * `maxParallel` of those may run in the background; past that, the slot stays
 * busy until the request really ends, so at most 2 × `maxParallel`
 * connections are ever open. The step ends when every image has its answer,
 * or at `deadlineMs`: what has no answer by then (started or not) fails.
 */
async function downloadAll(
  urls: string[],
  download: DownloadBytes,
  maxBytes: number,
  limits: WebImageLimits
): Promise<Map<string, string | null>> {
  const results = new Map<string, string | null>();
  let allAnswered: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => (allAnswered = resolve));
  let next = 0;
  let stopped = false;
  let lingering = 0; // timed-out requests still running

  const lane = async () => {
    while (!stopped && next < urls.length) {
      const url = urls[next++];
      const controller = new AbortController();
      // `then` so a downloader that throws synchronously still gives a promise.
      const request = Promise.resolve().then(() =>
        download(url, { signal: controller.signal, maxBytes })
      );
      const ended = request.then(
        () => undefined,
        () => undefined
      );
      let timedOut = false;
      let timer: number | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = window.setTimeout(() => {
          timedOut = true;
          controller.abort();
          resolve(null);
        }, limits.timeoutMs);
      });
      const answer = await Promise.race([
        request.then((body) => toDataUri(body, maxBytes)).catch(() => null),
        timeout,
      ]);
      window.clearTimeout(timer);
      if (!stopped) {
        results.set(url, answer);
        if (results.size === urls.length) allAnswered();
      }
      if (!timedOut) continue;
      if (lingering < limits.maxParallel) {
        lingering++;
        void ended.then(() => lingering--);
      } else {
        await ended;
      }
    }
  };

  let deadlineTimer: number | undefined;
  const deadline = new Promise<void>((resolve) => {
    deadlineTimer = window.setTimeout(resolve, limits.deadlineMs);
  });
  const lanes = Array.from({ length: Math.min(Math.max(1, limits.maxParallel), urls.length) }, lane);
  await Promise.race([Promise.all(lanes), answered, deadline]);
  stopped = true;
  window.clearTimeout(deadlineTimer);
  return new Map(results);
}

/**
 * Downloads one address as a data URI by the rules of the note's web images
 * (type sniffed from the bytes, `timeoutMs`, at most `maxBytes`), or `null`
 * when it fails or `maxBytes` leaves no room. Never throws. The logo
 * (logo.ts) comes through here.
 */
export async function downloadImage(
  url: string,
  download: DownloadBytes,
  maxBytes: number,
  limits: WebImageLimits = WEB_IMAGE_LIMITS
): Promise<string | null> {
  if (maxBytes <= 0) return null;
  const results = await downloadAll([url], download, maxBytes, limits);
  return results.get(url) ?? null;
}

/**
 * Replaces each web image the note shows (`![alt](https://…)`) with a data
 * URI downloaded by `download`. The alt text is kept as written, so a size
 * suffix (`![|300](https://…)`) survives.
 *
 * - Each distinct address is downloaded once; past `maxImages` distinct
 *   addresses the rest aren't fetched.
 * - The images must fit the request's base64 budget together with what the
 *   note already embeds (its vault images): they are placed in reading order
 *   while they fit, and the API is never sent more than it accepts.
 * - Every image that isn't embedded stays exactly as written (the engine
 *   prints it as text) and counts in `failed`, once per place it appears.
 */
export async function embedWebImages(
  markdown: string,
  download: DownloadBytes,
  limits: WebImageLimits = WEB_IMAGE_LIMITS
): Promise<WebImagesResult> {
  const images = findWebImages(markdown);
  if (images.length === 0) return { markdown, embedded: [], failed: 0 };

  // Counted as the server counts: base64 payloads only (`markdownSizes`).
  let budget = limits.imageB64Budget - markdownSizes(markdown).imageBytes;
  // Largest file whose padded base64 (4 per 3 bytes, rounded up) still fits:
  // lets `fetch` stop early.
  const maxBytes = Math.floor(budget / 4) * 3;
  const urls = maxBytes > 0 ? [...new Set(images.map((img) => img.url))].slice(0, limits.maxImages) : [];
  const dataUris = await downloadAll(urls, download, maxBytes, limits);

  // Splice by position (never `String.replace`, which would expand `$&` in the
  // alt text and hit the first identical occurrence, not this one).
  let out = "";
  let cursor = 0;
  let failed = 0;
  const embedded: EmbeddedImage[] = [];
  for (const img of images) {
    const dataUri = dataUris.get(img.url);
    // The server counts the payload after `;base64,` (ASCII: chars = bytes).
    const payload = dataUri ? dataUri.length - dataUri.indexOf(",") - 1 : 0;
    if (!dataUri || payload > budget) {
      failed++;
      continue;
    }
    budget -= payload;
    out += markdown.slice(cursor, img.start) + `![${img.alt}](${dataUri})`;
    cursor = img.end;
    embedded.push({ path: img.url, base64Length: payload });
  }
  return { markdown: out + markdown.slice(cursor), embedded, failed };
}
