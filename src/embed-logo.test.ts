import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { requestUrl, TFile, type RequestUrlParam } from "obsidian";
import DocFormatterPlugin from "./main";
import { MAX_IMAGE_B64_BYTES, imagesTooLargeMessage, markdownSizes } from "./limits";

const mockRequest = vi.mocked(requestUrl);

beforeAll(() => {
  // `window.setTimeout` in web-images.ts; the tests run in Node.
  vi.stubGlobal("window", globalThis);
});

afterEach(() => {
  mockRequest.mockReset();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PNG_URI = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

const note = (logoLine: string) => `---\ntitle: Relatório\n${logoLine}\ncover: true\n---\n\nTexto ![[foto.png]]\n`;

function file(path: string): TFile {
  return Object.assign(new TFile(), { path, extension: path.split(".").pop() ?? "" });
}

/**
 * The plugin over a fake vault: `links` maps (link text, note path) to a file,
 * `bytes` maps a file path to its contents.
 */
function pluginWith(links: Record<string, string>, bytes: Record<string, Uint8Array> = {}) {
  const app = {
    metadataCache: {
      getFirstLinkpathDest: vi.fn((link: string, source: string) => {
        const path = links[`${link}@${source}`] ?? links[link];
        return path ? file(path) : null;
      }),
    },
    vault: {
      readBinary: vi.fn(async (f: TFile) => {
        const b = bytes[f.path] ?? PNG;
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }),
    },
  };
  return { plugin: new DocFormatterPlugin(app as never, {} as never), app };
}

function response(status: number, body: Uint8Array) {
  return { status, headers: {}, arrayBuffer: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
}

describe("embedLogo (plugin)", () => {
  it("reads a wikilink logo from the vault, resolved from the note", async () => {
    const { plugin, app } = pluginWith({ "acme.png": "Logos/acme.png" });
    const out = await plugin.embedLogo(note('logo: "[[acme.png]]"'), "Clientes/Relatório.md");
    expect(out.markdown).toBe(note(`logo: "${PNG_URI}"`));
    expect(out.embedded).toEqual([{ path: "Logos/acme.png", base64Length: PNG_URI.length - 22 }]);
    expect(out.failed).toBeNull();
    expect(app.metadataCache.getFirstLinkpathDest).toHaveBeenCalledWith("acme.png", "Clientes/Relatório.md");
  });

  it("reads a path from the vault root or relative to the note, like the note's images", async () => {
    const { plugin } = pluginWith(
      { "imagens/acme.png": "imagens/acme.png", "../Logos/acme.jpg@Clientes/Nota.md": "Logos/acme.jpg" },
      { "Logos/acme.jpg": JPEG }
    );
    const root = await plugin.embedLogo(note("logo: imagens/acme.png"), "Clientes/Nota.md");
    expect(root.markdown).toContain(`logo: "${PNG_URI}"`);
    const relative = await plugin.embedLogo(note("logo: ../Logos/acme.jpg"), "Clientes/Nota.md");
    expect(relative.markdown).toContain(`logo: "data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}"`);
  });

  it("names an SVG logo as SVG", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const { plugin } = pluginWith({ "acme.svg": "acme.svg" }, { "acme.svg": svg });
    const out = await plugin.embedLogo(note('logo: "[[acme.svg]]"'), "Nota.md");
    expect(out.markdown).toContain('logo: "data:image/svg+xml;base64,');
  });

  it("leaves out a logo that isn't in the vault, or isn't an image, and says so", async () => {
    const { plugin, app } = pluginWith({ "contrato.pdf": "contrato.pdf" });
    for (const value of ["imagens/sumiu.png", '"[[contrato.pdf]]"']) {
      const out = await plugin.embedLogo(note(`logo: ${value}`), "Nota.md");
      expect(out.failed).toBe(value.replace(/"/g, ""));
      expect(out.markdown).toBe("---\ntitle: Relatório\ncover: true\n---\n\nTexto ![[foto.png]]\n");
    }
    // A PDF is never read, let alone sent.
    expect(app.vault.readBinary).not.toHaveBeenCalled();
  });

  it("downloads a web logo on the device with requestUrl", async () => {
    mockRequest.mockResolvedValue(response(200, PNG) as never);
    const { plugin } = pluginWith({});
    const out = await plugin.embedLogo(note("logo: https://x.org/logo.png"), "Nota.md");
    expect(out.markdown).toBe(note(`logo: "${PNG_URI}"`));
    expect(out.embedded).toEqual([{ path: "https://x.org/logo.png", base64Length: PNG_URI.length - 22 }]);
    expect(mockRequest.mock.calls[0][0]).toEqual({ url: "https://x.org/logo.png", method: "GET", throw: false });
  });

  it("leaves out a web logo that doesn't download", async () => {
    mockRequest.mockResolvedValue(response(404, PNG) as never);
    const { plugin } = pluginWith({});
    const out = await plugin.embedLogo(note("logo: https://x.org/logo.png"), "Nota.md");
    expect(out.failed).toBe("https://x.org/logo.png");
    expect(out.markdown).not.toContain("logo:");
  });

  it("counts the logo with the note's images against the 2 MB limit", async () => {
    // A 1.5 MB logo and a 1 MB image in the note: over the limit together.
    const { plugin } = pluginWith(
      { "acme.png": "acme.png", "foto.png": "foto.png" },
      { "acme.png": new Uint8Array(1_500_000), "foto.png": new Uint8Array(1_000_000) }
    );
    const logo = await plugin.embedLogo(note('logo: "[[acme.png]]"'), "Nota.md");
    const vault = await plugin.embedImages(logo.markdown, "Nota.md");
    expect(markdownSizes(vault.markdown).imageBytes).toBeGreaterThan(MAX_IMAGE_B64_BYTES);
    expect(imagesTooLargeMessage(vault.markdown, [...logo.embedded, ...vault.embedded])).toBe(
      "embedded images are too large (2.51 MB, limit 2.00 MB). Largest: acme.png (1.50 MB)."
    );
  });

  it("gives web images only what the logo leaves", async () => {
    // A 1.9 MB logo leaves ~0.1 MB: a 0.2 MB web image no longer fits.
    const web = new Uint8Array(200_000);
    web.set(PNG);
    mockRequest.mockImplementation(((p: RequestUrlParam) =>
      Promise.resolve(p.url === "https://x.org/foto.png" ? response(200, web) : response(404, PNG))) as never);
    const { plugin } = pluginWith({ "acme.png": "acme.png" }, { "acme.png": new Uint8Array(1_900_000) });
    const logo = await plugin.embedLogo(
      "---\nlogo: acme.png\n---\n\n![](https://x.org/foto.png)\n",
      "Nota.md"
    );
    const out = await plugin.embedWebImages(logo.markdown);
    expect(out.failed).toBe(1);
    expect(markdownSizes(out.markdown).imageBytes).toBeLessThanOrEqual(MAX_IMAGE_B64_BYTES);
  });
});
