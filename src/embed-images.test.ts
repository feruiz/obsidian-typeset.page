import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import DocFormatterPlugin from "./main";
import { embedAltText, parseImageSize, splitImageAlt } from "./images";

const BYTES = new Uint8Array([1, 2, 3]);
const BASE64 = Buffer.from(BYTES).toString("base64"); // "AQID"

function file(path: string): TFile {
  return Object.assign(new TFile(), { path, extension: path.split(".").pop() ?? "" });
}

/** The plugin over a fake vault that holds `files` (link text → file). */
function pluginWith(files: Record<string, TFile>) {
  const app = {
    metadataCache: {
      getFirstLinkpathDest: vi.fn((link: string) => files[link] ?? null),
    },
    vault: { readBinary: vi.fn(async () => BYTES.buffer.slice(0)) },
  };
  const plugin = new DocFormatterPlugin(app as never, {} as never);
  return { plugin, app };
}

describe("embedImages", () => {
  it("turns an Obsidian embed into a data URI", async () => {
    const { plugin } = pluginWith({ "foto.png": file("img/foto.png") });
    await expect(plugin.embedImages("Antes ![[foto.png]] depois")).resolves.toEqual({
      markdown: `Antes ![](data:image/png;base64,${BASE64}) depois`,
      embedded: [{ path: "img/foto.png", base64Length: BASE64.length }],
    });
  });

  it("keeps the alt text of a Markdown image and picks the JPEG type", async () => {
    const { plugin } = pluginWith({ "foto.jpg": file("foto.jpg") });
    await expect(plugin.embedImages("![legenda](foto.jpg)")).resolves.toEqual({
      markdown: `![legenda](data:image/jpeg;base64,${BASE64})`,
      embedded: [{ path: "foto.jpg", base64Length: BASE64.length }],
    });
  });

  it("leaves data URIs and remote images alone", async () => {
    const { plugin, app } = pluginWith({});
    const md = "![](data:image/png;base64,AAAA) ![](https://x.org/a.png)";
    await expect(plugin.embedImages(md)).resolves.toEqual({ markdown: md, embedded: [] });
    expect(app.metadataCache.getFirstLinkpathDest).not.toHaveBeenCalled();
  });

  it("leaves a link that does not resolve unchanged", async () => {
    const { plugin } = pluginWith({});
    const md = "![[sumiu.png]] e ![x](sumiu.jpg)";
    await expect(plugin.embedImages(md)).resolves.toEqual({ markdown: md, embedded: [] });
  });

  it("keeps the size of an Obsidian embed as an alt-text suffix", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    const uri = `data:image/png;base64,${BASE64}`;
    await expect(plugin.embedImages("![[foto.png|300]]")).resolves.toEqual({
      markdown: `![|300](${uri})`,
      embedded: [{ path: "foto.png", base64Length: BASE64.length }],
    });
    await expect(plugin.embedImages("![[foto.png| 300x200 ]]")).resolves.toMatchObject({
      markdown: `![|300x200](${uri})`,
    });
    await expect(plugin.embedImages("![[foto.png|Logo|300]]")).resolves.toMatchObject({
      markdown: `![Logo|300](${uri})`,
    });
  });

  it("keeps a caption that is not a size as the alt text", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    await expect(plugin.embedImages("![[foto.png|minha legenda]]")).resolves.toMatchObject({
      markdown: `![minha legenda](data:image/png;base64,${BASE64})`,
    });
  });

  it("keeps the escaped pipe of a sized embed inside a table", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    await expect(plugin.embedImages("| ![[foto.png\\|300]] | x |")).resolves.toMatchObject({
      markdown: `| ![\\|300](data:image/png;base64,${BASE64}) | x |`,
    });
  });

  it("keeps the size in a Markdown image's alt text", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    await expect(plugin.embedImages("![Logo|300x200](foto.png)")).resolves.toMatchObject({
      markdown: `![Logo|300x200](data:image/png;base64,${BASE64})`,
    });
  });

  it("replaces every copy of the same image and counts each one", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    const out = await plugin.embedImages("![[foto.png]]\n\n![[foto.png]]");
    expect(out.markdown).toBe(
      `![](data:image/png;base64,${BASE64})\n\n![](data:image/png;base64,${BASE64})`
    );
    // Each copy travels in the request, so each counts toward the image cap.
    expect(out.embedded).toEqual([
      { path: "foto.png", base64Length: BASE64.length },
      { path: "foto.png", base64Length: BASE64.length },
    ]);
  });
});

describe("image size helpers", () => {
  it("reads positive integer sizes only", () => {
    expect(parseImageSize("300")).toBe("300");
    expect(parseImageSize(" 300x200 ")).toBe("300x200");
    expect(parseImageSize("300X200")).toBe("300x200");
    for (const bad of ["", "0", "0x10", "10x0", "-3", "1.5", "50%", "10cm", "x200", "300x", "my caption", "99999999999"]) {
      expect(parseImageSize(bad), bad).toBeNull();
    }
  });

  it("splits a size suffix off the alt text", () => {
    expect(splitImageAlt("|300")).toEqual({ alt: "", size: "300" });
    expect(splitImageAlt("Logo |300x200")).toEqual({ alt: "Logo", size: "300x200" });
    expect(splitImageAlt("a|b|300")).toEqual({ alt: "a|b", size: "300" });
    expect(splitImageAlt("a|b")).toEqual({ alt: "a|b", size: null });
    expect(splitImageAlt("300")).toEqual({ alt: "300", size: null });
  });

  it("builds the alt text of an embed", () => {
    expect(embedAltText(undefined)).toBe("");
    expect(embedAltText("300")).toBe("|300");
    expect(embedAltText("300", true)).toBe("\\|300");
    expect(embedAltText("legenda")).toBe("legenda");
    expect(embedAltText("nota [1")).toBe("nota \\[1");
    expect(embedAltText("a]b")).toBe("a\\]b");
    expect(embedAltText("caption\\")).toBe("caption\\\\");
  });
});
