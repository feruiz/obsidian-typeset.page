import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { requestUrl, TFile, type RequestUrlParam } from "obsidian";
import DocFormatterPlugin from "./main";
import { WEB_IMAGE_LIMITS } from "./web-images";
import { MAX_IMAGE_B64_BYTES, MAX_IMAGE_FILE_BYTES, markdownSizes } from "./limits";

const mockRequest = vi.mocked(requestUrl);

beforeAll(() => {
  // `window.setTimeout` in web-images.ts; the tests run in Node.
  vi.stubGlobal("window", globalThis);
});

afterEach(() => {
  mockRequest.mockReset();
  vi.useRealTimers();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PNG_URI = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
const VAULT_BYTES = new Uint8Array([1, 2, 3]);

/** A requestUrl response carrying `body`. */
function response(status: number, body: Uint8Array | string) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return { status, headers: {}, arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

/** requestUrl answering from `routes` (address → response); unknown addresses get a 404 page. */
function serve(routes: Record<string, ReturnType<typeof response>>) {
  mockRequest.mockImplementation(((param: RequestUrlParam) =>
    Promise.resolve(routes[param.url] ?? response(404, "<html>Not found</html>"))) as never);
}

function pluginWith(files: Record<string, string> = {}) {
  const app = {
    metadataCache: {
      getFirstLinkpathDest: vi.fn((link: string) =>
        files[link] ? Object.assign(new TFile(), { path: files[link], extension: "png" }) : null
      ),
    },
    vault: { readBinary: vi.fn(async () => VAULT_BYTES.buffer.slice(0)) },
  };
  return new DocFormatterPlugin(app as never, {} as never);
}

describe("embedWebImages (plugin, requestUrl)", () => {
  it("downloads with a plain GET through requestUrl and embeds the image", async () => {
    serve({ "https://x.org/a.png": response(200, PNG) });
    const out = await pluginWith().embedWebImages("![foto](https://x.org/a.png)");
    expect(out).toEqual({
      markdown: `![foto](${PNG_URI})`,
      embedded: [{ path: "https://x.org/a.png", base64Length: PNG_URI.length - PNG_URI.indexOf(",") - 1 }],
      failed: 0,
    });
    const sent = mockRequest.mock.calls[0][0] as RequestUrlParam;
    expect(sent).toEqual({ url: "https://x.org/a.png", method: "GET", throw: false });
  });

  it("keeps the size suffix", async () => {
    serve({ "https://x.org/a.png": response(200, PNG) });
    const out = await pluginWith().embedWebImages("![|300](https://x.org/a.png)");
    expect(out.markdown).toBe(`![|300](${PNG_URI})`);
  });

  it("leaves a 404 as written, even when its body is an image", async () => {
    serve({ "https://x.org/a.png": response(404, PNG) });
    const md = "![](https://x.org/a.png)";
    await expect(pluginWith().embedWebImages(md)).resolves.toMatchObject({ markdown: md, failed: 1 });
  });

  it("leaves an HTML page served with status 200 as written", async () => {
    serve({ "https://x.org/a.png": response(200, "<!doctype html><title>Login</title>") });
    const md = "![](https://x.org/a.png)";
    await expect(pluginWith().embedWebImages(md)).resolves.toMatchObject({ markdown: md, failed: 1 });
  });

  it("leaves an image too big for the request's image budget as written", async () => {
    // 2,000,001 bytes still pads to exactly the cap; 2,000,002 is over.
    const big = new Uint8Array(MAX_IMAGE_FILE_BYTES + 2);
    big.set(PNG);
    serve({ "https://x.org/a.png": response(200, big) });
    const md = "![](https://x.org/a.png)";
    await expect(pluginWith().embedWebImages(md)).resolves.toMatchObject({ markdown: md, failed: 1 });
  });

  it("leaves an image as written when requestUrl throws", async () => {
    mockRequest.mockRejectedValue(new Error("net::ERR_NAME_NOT_RESOLVED"));
    const md = "![](https://x.org/a.png)";
    await expect(pluginWith().embedWebImages(md)).resolves.toMatchObject({ markdown: md, failed: 1 });
  });

  it("stops waiting after 10 seconds", async () => {
    vi.useFakeTimers();
    mockRequest.mockImplementation((() => new Promise(() => {})) as never);
    const md = "![](https://x.org/slow.png)";
    const pending = pluginWith().embedWebImages(md);
    await vi.advanceTimersByTimeAsync(9_999);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ markdown: md, failed: 1 });
  });

  it("never has more than 8 requests open, even when they hang past the timeout", async () => {
    vi.useFakeTimers();
    mockRequest.mockImplementation((() => new Promise(() => {})) as never);
    const md = Array.from({ length: 12 }, (_, i) => `![](https://x.org/${i}.png)`).join(" ");
    const pending = pluginWith().embedWebImages(md);
    await vi.advanceTimersByTimeAsync(WEB_IMAGE_LIMITS.deadlineMs);
    await expect(pending).resolves.toMatchObject({ markdown: md, failed: 12 });
    expect(mockRequest).toHaveBeenCalledTimes(8);
  });

  it("keeps the vault images and the web images under the API's image limit together", async () => {
    // A vault image of ~1.5 MB leaves room for a web image of ~0.3 MB, not ~0.5 MB.
    const vaultBytes = new Uint8Array(1_500_000);
    const web = (n: number) => {
      const b = new Uint8Array(n);
      b.set(PNG);
      return response(200, b);
    };
    serve({ "https://x.org/small.png": web(300_000), "https://x.org/big.png": web(500_000) });
    const plugin = pluginWith({ "local.png": "local.png" });
    (plugin.app as unknown as { vault: { readBinary: () => Promise<ArrayBuffer> } }).vault.readBinary = async () =>
      vaultBytes.buffer.slice(0);
    const vault = await plugin.embedImages(
      "![[local.png]]\n![s](https://x.org/small.png)\n![b](https://x.org/big.png)",
      "Note.md"
    );
    const out = await plugin.embedWebImages(vault.markdown);
    expect(out.failed).toBe(1);
    expect(out.markdown).toContain("![b](https://x.org/big.png)");
    expect(out.markdown).not.toContain("https://x.org/small.png");
    expect(markdownSizes(out.markdown).imageBytes).toBeLessThanOrEqual(MAX_IMAGE_B64_BYTES);
  });

  it("requests 20 images at most per note", async () => {
    serve(
      Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`https://x.org/${i}.png`, response(200, PNG)]))
    );
    const md = Array.from({ length: 25 }, (_, i) => `![](https://x.org/${i}.png)`).join("\n");
    const out = await pluginWith().embedWebImages(md);
    expect(mockRequest).toHaveBeenCalledTimes(20);
    expect(out.failed).toBe(5);
  });

  it("keeps 4 requests in flight at most", async () => {
    let running = 0;
    let peak = 0;
    mockRequest.mockImplementation((async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return response(200, PNG);
    }) as never);
    const md = Array.from({ length: 10 }, (_, i) => `![](https://x.org/${i}.png)`).join(" ");
    const out = await pluginWith().embedWebImages(md);
    expect(out.failed).toBe(0);
    expect(peak).toBe(4);
  });

  it("vault image, working web image, 404 and HTML page: two images, two failures", async () => {
    serve({
      "https://x.org/ok.png": response(200, PNG),
      "https://x.org/page": response(200, "<html><body>Hello</body></html>"),
    });
    const plugin = pluginWith({ "local.png": "local.png" });
    const md = [
      "![[local.png|300]]",
      "![web|200](https://x.org/ok.png)",
      "![gone](https://x.org/missing.png)",
      "![page](https://x.org/page)",
    ].join("\n");
    const vault = await plugin.embedImages(md, "Note.md");
    const out = await plugin.embedWebImages(vault.markdown);
    expect(out.failed).toBe(2);
    expect(out.markdown).toBe(
      [
        `![|300](data:image/png;base64,${Buffer.from(VAULT_BYTES).toString("base64")})`,
        `![web|200](${PNG_URI})`,
        "![gone](https://x.org/missing.png)",
        "![page](https://x.org/page)",
      ].join("\n")
    );
  });
});
