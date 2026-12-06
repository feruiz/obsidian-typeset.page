import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_B64_BYTES,
  MAX_IMAGE_FILE_BYTES,
  imagesTooLargeMessage,
  markdownSizes,
} from "./limits";

interface Vector {
  name: string;
  parts: [string, number][];
  text: number;
  image: number;
}

// The same vectors core/src/lambda.rs runs against `markdown_sizes`.
const { vectors } = JSON.parse(
  readFileSync(new URL("./test/markdown-sizes.json", import.meta.url), "utf8")
) as { vectors: Vector[] };

/** A note holding one data URI whose payload is `length` base64 characters. */
const note = (length: number) => `![](data:image/png;base64,${"A".repeat(length)})`;

describe("markdownSizes", () => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", (_name, v) => {
    const markdown = v.parts.map(([s, n]) => s.repeat(n)).join("");
    expect(markdownSizes(markdown)).toEqual({ textBytes: v.text, imageBytes: v.image });
  });

  it("is linear: 5 MB of `data:` takes milliseconds", () => {
    const started = Date.now();
    expect(markdownSizes("data:".repeat(1_000_000)).imageBytes).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("imagesTooLargeMessage", () => {
  it("says nothing when there are no images", () => {
    expect(imagesTooLargeMessage("just text", [])).toBeNull();
  });

  it("says nothing at exactly the limit, which the server accepts too", () => {
    const md = note(MAX_IMAGE_B64_BYTES);
    expect(markdownSizes(md).imageBytes).toBe(MAX_IMAGE_B64_BYTES);
    expect(imagesTooLargeMessage(md, [{ path: "a.png", base64Length: MAX_IMAGE_B64_BYTES }])).toBeNull();
  });

  it("names the total, the limit and the largest image when over", () => {
    // Files of 2.1, 0.9 and 0.6 MB: base64 is 4/3 of each.
    const sizes = [2_800_000, 1_200_000, 800_000];
    const md = sizes.map(note).join("\n");
    const message = imagesTooLargeMessage(md, [
      { path: "Fotos/praia.jpg", base64Length: sizes[0] },
      { path: "b.png", base64Length: sizes[1] },
      { path: "c.png", base64Length: sizes[2] },
    ]);
    expect(message).toBe(
      "embedded images are too large (3.60 MB, limit 2.00 MB). Largest: Fotos/praia.jpg (2.10 MB)."
    );
  });

  it("never shows a total equal to the limit when over it", () => {
    const message = imagesTooLargeMessage(note(MAX_IMAGE_B64_BYTES + 1), []);
    expect(message).toBe("embedded images are too large (2.01 MB, limit 2.00 MB).");
  });

  it("counts data URIs already in the note, not only the ones it inlined", () => {
    const half = MAX_IMAGE_B64_BYTES / 2;
    const inlined = { path: "a.png", base64Length: half };
    expect(imagesTooLargeMessage(note(half), [inlined])).toBeNull();
    // A pasted data URI pushes the same export over the cap.
    const message = imagesTooLargeMessage(`${note(half)}\n${note(half + 1)}`, [inlined]);
    expect(message).toMatch(/^embedded images are too large \(2\.01 MB, limit 2\.00 MB\)\. Largest: a\.png/);
  });
});

describe("limits", () => {
  it("caps images at 2 MB of files, 2,666,668 characters of base64", () => {
    expect(MAX_IMAGE_FILE_BYTES).toBe(2_000_000);
    expect(MAX_IMAGE_B64_BYTES).toBe(2_666_668);
    // A 2,000,000-byte file encodes to exactly the cap.
    expect(Buffer.alloc(MAX_IMAGE_FILE_BYTES).toString("base64").length).toBe(MAX_IMAGE_B64_BYTES);
  });
});
