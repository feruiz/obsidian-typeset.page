// Size limits of one export request, and the image check the plugin runs
// before uploading. Pure (no `obsidian` import), so any client can use it.
// Tests: limits.test.ts.

/**
 * Most Markdown text one request may carry; embedded images don't count. The
 * server checks it. Mirrors `MAX_TEXT_BYTES` in core/src/lambda.rs.
 */
export const MAX_TEXT_BYTES = 512_000;

/**
 * Most image data one request may carry, in bytes of image file: 2 MB, the
 * number users see. Mirrors `MAX_IMAGE_FILE_BYTES` in core/src/lambda.rs;
 * change both together.
 */
export const MAX_IMAGE_FILE_BYTES = 2_000_000;

/**
 * The same cap as it is checked: base64 payload bytes of every data URI in
 * the note together, whatever their source (vault images the plugin inlined,
 * web images, data URIs written in the note), counted by `markdownSizes`.
 * Padded base64 of 2,000,000 bytes is 2,666,668 characters, so a 2 MB file
 * fits exactly. Mirrors `MAX_IMAGE_B64_BYTES` in core/src/lambda.rs.
 */
export const MAX_IMAGE_B64_BYTES = Math.ceil(MAX_IMAGE_FILE_BYTES / 3) * 4;

/** Longest media type a data URI may have to count as image. Mirrors core/src/lambda.rs. */
export const MAX_MEDIA_TYPE_BYTES = 256;

const SCHEME = "data:";
const MARKER = ";base64,";
const MEDIA_TYPE_CHAR = /[A-Za-z0-9!#$&^_.+\-/;=]/;
const BASE64_CHAR = /[A-Za-z0-9+/=]/;

/**
 * Splits a Markdown body into text and embedded-image bytes, by the rule the
 * API applies (`markdown_sizes` in core/src/lambda.rs; both run the vectors in
 * src/test/markdown-sizes.json). A data URI is `data:` + a media type of
 * at most `MAX_MEDIA_TYPE_BYTES` characters, each a letter, digit or one of
 * `!#$&^_.+-/;=` + `;base64,` + the run of base64 characters that follows.
 * Only that run (the payload) is image; everything else, `data:…;base64,`
 * included, is text, in UTF-8 bytes. Linear in the input.
 */
export function markdownSizes(markdown: string): { textBytes: number; imageBytes: number } {
  let imageBytes = 0;
  let i = 0;
  for (;;) {
    const start = markdown.indexOf(SCHEME, i);
    if (start < 0) break;
    const typeStart = start + SCHEME.length;
    let j = typeStart;
    while (
      j < markdown.length &&
      j - typeStart <= MAX_MEDIA_TYPE_BYTES &&
      !markdown.startsWith(MARKER, j) &&
      MEDIA_TYPE_CHAR.test(markdown[j])
    ) {
      j++;
    }
    if (j - typeStart > MAX_MEDIA_TYPE_BYTES || !markdown.startsWith(MARKER, j)) {
      // Not a data URI. Every character before `j` is a media-type character
      // and `:` is not one, so the next `data:` starts no earlier than `j - 4`.
      i = Math.max(typeStart, j - (SCHEME.length - 1));
      continue;
    }
    const payloadStart = j + MARKER.length;
    j = payloadStart;
    while (j < markdown.length && BASE64_CHAR.test(markdown[j])) j++;
    // Media type and payload are ASCII: one character is one byte.
    imageBytes += j - payloadStart;
    i = j;
  }
  return { textBytes: new TextEncoder().encode(markdown).length - imageBytes, imageBytes };
}

/** One image inlined by the export, and the size of its base64 payload. */
export interface EmbeddedImage {
  /** What the notice names: the vault path, or the address of a web image. */
  path: string;
  base64Length: number;
}

/**
 * A base64 length as the size of its file in MB, two decimals. `up` rounds up
 * (sizes), otherwise down (the limit), so a total over the limit never shows
 * the same number as the limit.
 */
function megabytes(base64Length: number, up: boolean): string {
  const hundredths = (base64Length * 3) / 40_000; // ×3/4 → bytes, ÷10,000 → 0.01 MB
  return `${((up ? Math.ceil(hundredths) : Math.floor(hundredths)) / 100).toFixed(2)} MB`;
}

/**
 * `null` when the images in the final Markdown fit in `limit` (base64 bytes,
 * every data URI together, counted by `markdownSizes`), otherwise the reason,
 * e.g. "embedded images are too large (3.60 MB, limit 2.00 MB). Largest:
 * Photos/beach.jpg (2.10 MB)." Sizes are of the files, not their base64.
 * `embedded` (the images the export inlined) only names the largest one.
 */
export function imagesTooLargeMessage(
  markdown: string,
  embedded: EmbeddedImage[],
  limit: number = MAX_IMAGE_B64_BYTES
): string | null {
  const total = markdownSizes(markdown).imageBytes;
  if (total <= limit) return null;
  let message = `embedded images are too large (${megabytes(total, true)}, limit ${megabytes(limit, false)}).`;
  if (embedded.length > 0) {
    const largest = embedded.reduce((a, b) => (b.base64Length > a.base64Length ? b : a));
    message += ` Largest: ${largest.path} (${megabytes(largest.base64Length, true)}).`;
  }
  return message;
}
