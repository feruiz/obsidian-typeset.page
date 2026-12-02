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
