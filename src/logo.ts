// The logo a note names in its frontmatter (`logo:`), resolved on the
// person's device and sent inline as a data URI in place of what was written.
//
// The engine never reads a path nor downloads anything: it uses `logo` only
// when it is a `data:` URI and ignores any other value. So the clients do the
// work here: a vault file (path from the vault root, relative to the note, or
// a wikilink, resolved like the note's images) is read by the plugin, and a
// web address is downloaded by the same routine as the note's web images
// (web-images.ts), by the plugin and by the site's converter.
//
// Shared by both clients: web/src/lib/converter.ts imports this file, so it
// stays pure. No `obsidian` import, no Node API and no network call of its
// own: each client passes its vault reader and its downloader. Tests:
// logo.test.ts (rules) and embed-logo.test.ts (the plugin).

import { parseMarkdownImageDest } from "./images";
import { type EmbeddedImage, markdownSizes } from "./limits";
import { type DownloadBytes, downloadImage, WEB_IMAGE_LIMITS, type WebImageLimits } from "./web-images";

/** The `logo` entry of a note's frontmatter: its lines, by position, and its value. */
export interface LogoField {
  /** Start of the `logo:` line. */
  start: number;
  /** End of the entry, past its last newline (a list entry spans several lines). */
  end: number;
  /** The value as YAML reads it (quotes removed), trimmed. */
  value: string;
}

/** Where a logo comes from, by what the person wrote. */
export type LogoSource =
  | { kind: "data" }
  | { kind: "web"; url: string }
  | { kind: "vault"; linkpath: string };

export interface LogoResult {
  /** The Markdown with `logo:` holding the data URI, or without the entry when it failed. */
  markdown: string;
  /** The logo, when it was inlined here, for `imagesTooLargeMessage`. */
  embedded: EmbeddedImage[];
  /** What the note asked for, when it couldn't be used (for the notice); otherwise `null`. */
  failed: string | null;
}

/** A vault file as a data URI, or `null` (no such file, not an image, unreadable). */
export type ReadVaultImage = (
  linkpath: string
) => Promise<{ dataUri: string; path: string; base64Length: number } | null>;

// Rust's `str::trim_start` (core/src/frontmatter.rs): Unicode White_Space,
// which, unlike JavaScript's `trimStart`, leaves a byte-order mark alone.
const LEADING_SPACE = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*/;

/**
 * The frontmatter's YAML as the engine finds it (`frontmatter::parse`): after
 * leading whitespace, a `---` line, then everything up to the next line that
 * starts with `---`. `null` when there is none.
 */
export function frontmatterRange(markdown: string): { start: number; end: number } | null {
  const lead = LEADING_SPACE.exec(markdown)?.[0].length ?? 0;
  if (!markdown.startsWith("---", lead)) return null;
  const firstNewline = markdown.indexOf("\n", lead);
  if (firstNewline < 0) return null;
  const start = firstNewline + 1;
  if (markdown.startsWith("---", start)) return { start, end: start };
  const close = markdown.indexOf("\n---", start);
  return close < 0 ? null : { start, end: close + 1 };
}

/** A YAML scalar as written on one line: quoted, single-quoted or plain (comment dropped). */
function yamlScalar(raw: string): string {
  const text = raw.trim();
  if (text.startsWith('"')) {
    let out = "";
    for (let i = 1; i < text.length; i++) {
      const c = text[i];
      if (c === '"') break;
      if (c === "\\" && i + 1 < text.length) {
        out += text[++i];
        continue;
      }
      out += c;
    }
    return out.trim();
  }
  if (text.startsWith("'")) {
    let out = "";
    for (let i = 1; i < text.length; i++) {
      if (text[i] === "'") {
        if (text[i + 1] !== "'") break;
        i++;
      }
      out += text[i];
    }
    return out.trim();
  }
  // Plain: a ` #` starts a comment.
  const comment = text.search(/\s#/);
  return (comment < 0 ? text : text.slice(0, comment)).trim();
}

/**
 * The top-level `logo:` entry of the note's frontmatter, or `null`. The value
 * may sit on the same line (`logo: imagens/acme.png`, `logo: "[[acme.png]]"`)
 * or, as Obsidian writes a list property, as the first item under it
 * (`logo:` then `  - "[[acme.png]]"`).
 */
export function findLogoField(markdown: string): LogoField | null {
  const fm = frontmatterRange(markdown);
  if (!fm) return null;
  const yaml = markdown.slice(fm.start, fm.end);
  const line = /^logo[ \t]*:([^\n]*)(\n|$)/m.exec(yaml);
  if (!line) return null;
  const start = fm.start + line.index;
  let end = start + line[0].length;
  let value = yamlScalar(line[1]);
  if (value === "") {
    // A list: indented `- item` lines; the first item is the logo.
    const items = /^((?:[ \t]+-[^\n]*(?:\n|$))+)/.exec(markdown.slice(end, fm.end));
    if (items) {
      const first = /^[ \t]+-[ \t]*([^\n]*)/.exec(items[1]);
      value = first ? yamlScalar(first[1]) : "";
      end += items[1].length;
    }
  }
  return { start, end, value };
}

/**
 * What a `logo` value points at: a data URI (already inline), a web address,
 * or a vault file — a wikilink (`[[acme.png]]`, `![[Logos/acme.png|alias]]`),
 * a Markdown link or image (`![](imagens/acme.png)`), or a bare path
 * (`imagens/acme.png`, `<imagens/a b.png>`, `imagens/a%20b.png`). `null` for
 * an empty value.
 */
export function logoSource(value: string): LogoSource | null {
  const text = value.trim();
  if (text === "") return null;
  if (/^data:/i.test(text)) return { kind: "data" };
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (url.protocol === "http:" || url.protocol === "https:") return { kind: "web", url: url.href };
    } catch {
      // Not a valid address: falls through as a path that won't resolve.
    }
  }
  const wiki = /^!?\[\[([^\]]+)\]\]$/.exec(text);
  if (wiki) {
    const target = wiki[1].split("|")[0];
    // Obsidian's link path: the link text minus any `#heading` / `#^block`.
    const linkpath = target.split("#")[0].trim();
    return linkpath ? { kind: "vault", linkpath } : null;
  }
  const link = /^!?\[[^\]]*\]\((.+)\)$/.exec(text);
  const dest = parseMarkdownImageDest(link ? link[1] : text);
  if (dest === null) {
    // A link whose destination is a web address or a data URI.
    return link ? logoSource(link[1].trim().replace(/^<|>$/g, "")) : null;
  }
  return dest ? { kind: "vault", linkpath: dest } : null;
}

/** "Logo not found: imagens/acme.png. Exported without it." */
export function logoFailureMessage(failed: string): string {
  const source = logoSource(failed);
  return source?.kind === "web"
    ? `Logo couldn't be downloaded: ${failed}. Exported without it.`
    : `Logo not found: ${failed}. Exported without it.`;
}

/**
 * Resolves the note's `logo` and writes it back as a data URI
 * (`logo: "data:image/png;base64,…"`), so the engine gets the image itself.
 *
 * - A data URI stays as written (the engine checks it).
 * - A vault file is read by `readVault` (resolved like the note's images).
 * - A web address is downloaded by `download`, with the rules of the note's
 *   web images: the type sniffed from the bytes, `timeoutMs`, and the
 *   request's image budget less what the note already embeds.
 * - Anything that fails takes the entry out, so no path or address leaves the
 *   device, and comes back in `failed` for the notice. The export goes on
 *   without a logo.
 *
 * The logo counts in the 2 MB image limit like any image: it is a data URI in
 * the Markdown, and `markdownSizes` counts every one, frontmatter included,
 * the same way the server does.
 */
export async function embedLogo(
  markdown: string,
  readVault: ReadVaultImage,
  download: DownloadBytes,
  limits: WebImageLimits = WEB_IMAGE_LIMITS
): Promise<LogoResult> {
  const field = findLogoField(markdown);
  const source = field ? logoSource(field.value) : null;
  if (!field || !source || source.kind === "data") return { markdown, embedded: [], failed: null };

  let image: EmbeddedImage | null = null;
  let dataUri: string | null = null;
  if (source.kind === "vault") {
    const read = await readVault(source.linkpath).catch(() => null);
    if (read) {
      dataUri = read.dataUri;
      image = { path: read.path, base64Length: read.base64Length };
    }
  } else {
    const budget = limits.imageB64Budget - markdownSizes(markdown).imageBytes;
    // Largest file whose padded base64 still fits (as in embedWebImages).
    const maxBytes = Math.floor(budget / 4) * 3;
    dataUri = await downloadImage(source.url, download, maxBytes, limits);
    if (dataUri) image = { path: source.url, base64Length: dataUri.length - dataUri.indexOf(",") - 1 };
  }

  const before = markdown.slice(0, field.start);
  const after = markdown.slice(field.end);
  if (!dataUri || !image) return { markdown: before + after, embedded: [], failed: field.value };
  // Base64 and the media type hold no `"` or `\`: a plain double-quoted scalar.
  const newline = markdown.slice(field.start, field.end).endsWith("\n") ? "\n" : "";
  return { markdown: `${before}logo: "${dataUri}"${newline}${after}`, embedded: [image], failed: null };
}
