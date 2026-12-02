import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import DocFormatterPlugin from "./main";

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
    await expect(plugin.embedImages("Antes ![[foto.png]] depois")).resolves.toBe(
      `Antes ![](data:image/png;base64,${BASE64}) depois`
    );
  });

  it("keeps the alt text of a Markdown image and picks the JPEG type", async () => {
    const { plugin } = pluginWith({ "foto.jpg": file("foto.jpg") });
    await expect(plugin.embedImages("![legenda](foto.jpg)")).resolves.toBe(
      `![legenda](data:image/jpeg;base64,${BASE64})`
    );
  });

  it("leaves data URIs and remote images alone", async () => {
    const { plugin, app } = pluginWith({});
    const md = "![](data:image/png;base64,AAAA) ![](https://x.org/a.png)";
    await expect(plugin.embedImages(md)).resolves.toBe(md);
    expect(app.metadataCache.getFirstLinkpathDest).not.toHaveBeenCalled();
  });

  it("leaves a link that does not resolve unchanged", async () => {
    const { plugin } = pluginWith({});
    const md = "![[sumiu.png]] e ![x](sumiu.jpg)";
    await expect(plugin.embedImages(md)).resolves.toBe(md);
  });

  it("replaces every copy of the same image", async () => {
    const { plugin } = pluginWith({ "foto.png": file("foto.png") });
    const out = await plugin.embedImages("![[foto.png]]\n\n![[foto.png]]");
    expect(out).toBe(
      `![](data:image/png;base64,${BASE64})\n\n![](data:image/png;base64,${BASE64})`
    );
  });
});
