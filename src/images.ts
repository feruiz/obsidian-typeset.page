// Pure helpers for embedding a note's images before export. No `obsidian`
// import, so they can be bundled and checked on their own.

// Mirrors `IMAGE_EXTENSIONS` in core/src/images.rs. Change both together.
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif"];

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
};

export function isImageExtension(ext: string): boolean {
  return IMAGE_EXTENSIONS.includes(ext.toLowerCase());
}

export function mimeForExtension(ext: string): string {
  return MIME_BY_EXTENSION[ext.toLowerCase()] ?? "application/octet-stream";
}

/**
 * Takes what sits between the parentheses of `![alt](...)` and returns the
 * local path it points to, or `null` when it is remote (`http(s)://`) or
 * already inline (`data:`). Handles `<angle brackets>`, a trailing
 * `"title"` / `'title'`, and percent-encoding (`Pasted%20image.png`).
 */
export function parseMarkdownImageDest(raw: string): string | null {
  let dest = raw.trim();

  const close = dest.indexOf(">");
  if (dest.startsWith("<") && close > 0) {
    dest = dest.slice(1, close);
  } else {
    dest = dest.replace(/\s+("[^"]*"|'[^']*')$/, "");
  }

  if (/^(data:|https?:\/\/)/i.test(dest)) return null;

  try {
    return decodeURIComponent(dest);
  } catch {
    return dest;
  }
}

/**
 * Reads a size written after an image's alt text, Obsidian style: `300`
 * (width) or `300x200` (width × height), in pixels. Only positive integers
 * count, so a caption such as `my caption` is not a size. Returns the size
 * normalized (`"300"`, `"300x200"`) or `null`. Mirrors `parse_size` in
 * core/src/images.rs: the engine reads the same suffix.
 */
export function parseImageSize(text: string): string | null {
  const m = /^\s*(\d+)(?:[xX](\d+))?\s*$/.exec(text);
  if (!m) return null;
  const width = Number(m[1]);
  const height = m[2] === undefined ? null : Number(m[2]);
  const valid = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff;
  if (!valid(width) || (height !== null && !valid(height))) return null;
  return height === null ? `${width}` : `${width}x${height}`;
}

/**
 * Splits the alt text of `![alt|300](x.png)` into the text and the size it
 * ends with: `"Logo|300"` → `{ alt: "Logo", size: "300" }`. Without a valid
 * suffix the alt text comes back whole and `size` is `null`.
 */
export function splitImageAlt(alt: string): { alt: string; size: string | null } {
  const pipe = alt.lastIndexOf("|");
  if (pipe >= 0) {
    const size = parseImageSize(alt.slice(pipe + 1));
    if (size !== null) return { alt: alt.slice(0, pipe).trimEnd(), size };
  }
  return { alt, size: null };
}

/**
 * The Markdown alt text for an Obsidian embed `![[x.png|rest]]`, given what
 * follows the first pipe (`undefined` when there is none). A size keeps its
 * pipe (`300` → `|300`) so the engine reads it as a size, not as text; a
 * caption becomes the alt text. `escapedPipe` is true for `![[x.png\|300]]`,
 * the form Obsidian uses inside a table: the pipe stays escaped (`\|300`) so
 * the cell isn't split.
 */
export function embedAltText(rest: string | undefined, escapedPipe = false): string {
  if (rest === undefined) return "";
  const text = rest.trim();
  const size = parseImageSize(text);
  if (size !== null) return `${escapedPipe ? "\\|" : "|"}${size}`;
  // A bracket, or a backslash at the very end, would end `![...]` early.
  // Mirrors `caption_alt` in core/src/images.rs.
  const alt = text.replace(/[[\]]/g, "\\$&");
  const trailing = alt.length - alt.replace(/\\+$/, "").length;
  return trailing % 2 === 1 ? `${alt}\\` : alt;
}
