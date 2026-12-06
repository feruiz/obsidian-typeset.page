import { beforeAll, describe, expect, it, vi } from "vitest";
import { embedLogo, findLogoField, logoFailureMessage, logoSource } from "./logo";
import { MAX_IMAGE_B64_BYTES, imagesTooLargeMessage, markdownSizes } from "./limits";
import { WEB_IMAGE_LIMITS } from "./web-images";

beforeAll(() => {
  // `window.setTimeout` in web-images.ts; the tests run in Node.
  vi.stubGlobal("window", globalThis);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PNG_URI = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');

const note = (logoLines: string, body = "Texto.\n") =>
  `---\ntitle: Relatório\n${logoLines}\ncover: true\n---\n\n${body}`;

const noVault = async () => null;
const noDownload = () => Promise.reject(new Error("no network in this test"));

describe("findLogoField", () => {
  it("reads plain, quoted and wikilink values", () => {
    expect(findLogoField(note("logo: imagens/acme.png"))?.value).toBe("imagens/acme.png");
    expect(findLogoField(note('logo: "[[acme.png]]"'))?.value).toBe("[[acme.png]]");
    expect(findLogoField(note("logo: '[[it''s.png]]'"))?.value).toBe("[[it's.png]]");
    expect(findLogoField(note('logo: "a \\"b\\".png"'))?.value).toBe('a "b".png');
    expect(findLogoField(note("logo: acme.png # the client"))?.value).toBe("acme.png");
    expect(findLogoField(note("logo: https://x.org/l.png#frag"))?.value).toBe("https://x.org/l.png#frag");
  });

  it("takes the first item of a list property, spanning its lines", () => {
    const md = note('logo:\n  - "[[acme.png]]"\n  - other.png');
    const field = findLogoField(md);
    expect(field?.value).toBe("[[acme.png]]");
    expect(md.slice(field!.start, field!.end)).toBe('logo:\n  - "[[acme.png]]"\n  - other.png\n');
  });

  it("only looks at the top level of the frontmatter", () => {
    expect(findLogoField("---\nbrand:\n  logo: x.png\n---\n")).toBeNull();
    expect(findLogoField("Texto\n\nlogo: x.png\n")).toBeNull();
    expect(findLogoField("---\ntitle: T\n---\n\nlogo: x.png\n")).toBeNull();
    expect(findLogoField("---\nlogo: x.png\n")).toBeNull(); // never closed: no frontmatter
    expect(findLogoField("\n\n---\nlogo: x.png\n---\n")?.value).toBe("x.png");
  });
});

describe("logoSource", () => {
  it("tells data URIs, web addresses and vault files apart", () => {
    expect(logoSource("data:image/png;base64,AAAA")).toEqual({ kind: "data" });
    expect(logoSource("https://x.org/a b.png")).toEqual({ kind: "web", url: "https://x.org/a%20b.png" });
    expect(logoSource("[[acme.png]]")).toEqual({ kind: "vault", linkpath: "acme.png" });
    expect(logoSource("![[Logos/acme.png|logo]]")).toEqual({ kind: "vault", linkpath: "Logos/acme.png" });
    expect(logoSource("[[acme.png#x]]")).toEqual({ kind: "vault", linkpath: "acme.png" });
    expect(logoSource("imagens/acme.png")).toEqual({ kind: "vault", linkpath: "imagens/acme.png" });
    expect(logoSource("../imagens/a%20b.png")).toEqual({ kind: "vault", linkpath: "../imagens/a b.png" });
    expect(logoSource("<imagens/a b.png>")).toEqual({ kind: "vault", linkpath: "imagens/a b.png" });
    expect(logoSource("![](imagens/acme.png)")).toEqual({ kind: "vault", linkpath: "imagens/acme.png" });
    expect(logoSource("![](https://x.org/l.png)")).toEqual({ kind: "web", url: "https://x.org/l.png" });
    expect(logoSource("")).toBeNull();
    expect(logoSource("[[ ]]")).toBeNull();
  });
});

describe("embedLogo", () => {
  it("writes a vault logo back as a data URI and lists it", async () => {
    const readVault = vi.fn(async (linkpath: string) =>
      linkpath === "acme.png" ? { dataUri: PNG_URI, path: "Logos/acme.png", base64Length: 16 } : null
    );
    const out = await embedLogo(note('logo: "[[acme.png]]"'), readVault, noDownload);
    expect(out).toEqual({
      markdown: note(`logo: "${PNG_URI}"`),
      embedded: [{ path: "Logos/acme.png", base64Length: 16 }],
      failed: null,
    });
    expect(readVault).toHaveBeenCalledWith("acme.png");
  });

  it("leaves a data URI and a note without logo alone", async () => {
    for (const md of [note(`logo: "${PNG_URI}"`), note(""), "Sem frontmatter.\n", note("logo:")]) {
      await expect(embedLogo(md, noVault, noDownload)).resolves.toEqual({ markdown: md, embedded: [], failed: null });
    }
  });

  it("takes a logo that doesn't resolve out of the note and reports it", async () => {
    const out = await embedLogo(note("logo: imagens/sumiu.png"), noVault, noDownload);
    expect(out).toEqual({ markdown: note("").replace("\n\ncover", "\ncover"), embedded: [], failed: "imagens/sumiu.png" });
    expect(out.markdown).not.toContain("sumiu");
    expect(logoFailureMessage(out.failed!)).toBe("Logo not found: imagens/sumiu.png. Exported without it.");
  });

  it("survives a vault reader that throws", async () => {
    const out = await embedLogo(note("logo: a.png"), () => Promise.reject(new Error("io")), noDownload);
    expect(out.failed).toBe("a.png");
  });

  it("downloads a web logo with the web-image rules", async () => {
    const download = vi.fn(async () => SVG);
    const out = await embedLogo(note("logo: https://x.org/logo.svg"), noVault, download);
    const uri = `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`;
    expect(out.markdown).toBe(note(`logo: "${uri}"`));
    expect(out.embedded).toEqual([{ path: "https://x.org/logo.svg", base64Length: uri.length - uri.indexOf(",") - 1 }]);
    expect(download).toHaveBeenCalledWith("https://x.org/logo.svg", expect.objectContaining({ maxBytes: expect.any(Number) }));
  });

  it("reports a web logo that fails, isn't an image or times out", async () => {
    const html = async () => new TextEncoder().encode("<html>login</html>");
    const hang = () => new Promise<Uint8Array>(() => undefined);
    const limits = { ...WEB_IMAGE_LIMITS, timeoutMs: 20, deadlineMs: 50 };
    for (const download of [noDownload, html, hang]) {
      const out = await embedLogo(note("logo: https://x.org/l.png"), noVault, download, limits);
      expect(out.failed).toBe("https://x.org/l.png");
      expect(out.markdown).not.toContain("x.org");
    }
    expect(logoFailureMessage("https://x.org/l.png")).toBe(
      "Logo couldn't be downloaded: https://x.org/l.png. Exported without it."
    );
  });

  it("fits a web logo in what the note's images leave of the limit", async () => {
    // The note already carries images up to 8 bytes short of the limit.
    const filler = `![](data:image/png;base64,${"A".repeat(MAX_IMAGE_B64_BYTES - 8)})`;
    const md = note("logo: https://x.org/l.png", filler);
    let asked = -1;
    const download = async (_url: string, { maxBytes }: { maxBytes: number }) => {
      asked = maxBytes;
      return PNG; // 12 bytes: over the 6 that fit
    };
    const out = await embedLogo(md, noVault, download);
    expect(asked).toBe(6);
    expect(out.failed).toBe("https://x.org/l.png");
  });

  it("counts toward the image limit like any image", async () => {
    const big = `data:image/png;base64,${"A".repeat(MAX_IMAGE_B64_BYTES)}`;
    const readVault = async () => ({ dataUri: big, path: "Logos/huge.png", base64Length: MAX_IMAGE_B64_BYTES });
    const out = await embedLogo(note("logo: huge.png", `![](${PNG_URI})`), readVault, noDownload);
    expect(markdownSizes(out.markdown).imageBytes).toBe(MAX_IMAGE_B64_BYTES + 16);
    expect(imagesTooLargeMessage(out.markdown, out.embedded)).toContain("Largest: Logos/huge.png");
  });
});
