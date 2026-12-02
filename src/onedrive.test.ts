import { afterEach, describe, expect, it, vi } from "vitest";
import { requestUrl, type RequestUrlParam } from "obsidian";
import { resolveSharingUrl } from "./onedrive";

const mockRequest = vi.mocked(requestUrl);
afterEach(() => mockRequest.mockReset());

const ok = (json: unknown) => ({ status: 200, json, headers: {}, text: "", arrayBuffer: new ArrayBuffer(0) });

describe("resolveSharingUrl", () => {
  it("takes the drive id from parentReference", async () => {
    mockRequest.mockResolvedValueOnce(ok({ id: "item1", parentReference: { driveId: "drive1" } }));
    await expect(resolveSharingUrl("https://x.sharepoint.com/a.docx", "t")).resolves.toEqual({
      driveId: "drive1",
      itemId: "item1",
    });
  });

  it("falls back to remoteItem.parentReference", async () => {
    mockRequest.mockResolvedValueOnce(
      ok({ id: "item2", remoteItem: { parentReference: { driveId: "drive2" } } })
    );
    await expect(resolveSharingUrl("https://x/a", "t")).resolves.toEqual({
      driveId: "drive2",
      itemId: "item2",
    });
  });

  it("rejects a response without an item id", async () => {
    mockRequest.mockResolvedValueOnce(ok({ parentReference: { driveId: "drive1" } }));
    await expect(resolveSharingUrl("https://x/a", "t")).rejects.toThrow("missing driveId or itemId");
  });

  it("rejects a non-200 status, naming it", async () => {
    mockRequest.mockResolvedValueOnce({ status: 404, json: {}, headers: {}, text: "", arrayBuffer: new ArrayBuffer(0) });
    await expect(resolveSharingUrl("https://x/a", "t")).rejects.toThrow("(404)");
  });

  it("encodes non-Latin URLs as unpadded base64url", async () => {
    mockRequest.mockResolvedValueOnce(ok({ id: "i", parentReference: { driveId: "d" } }));
    await resolveSharingUrl("https://x.sharepoint.com/Relatório/報告.docx", "t");
    const url = (mockRequest.mock.calls[0][0] as RequestUrlParam).url;
    const prefix = "https://graph.microsoft.com/v1.0/shares/";
    expect(url.startsWith(prefix)).toBe(true);
    const encoded = url.slice(prefix.length, url.indexOf("/driveItem"));
    expect(encoded).not.toMatch(/[+/=]/);
  });

  // Suspected defect, not fixed here (OneDrive is not the focus; see task 005/008):
  // Microsoft Graph documents the share id as `u!` FOLLOWED BY the base64url of the
  // URL. encodeSharingUrl (onedrive.ts) base64-encodes "u!" + url instead, so the
  // id never starts with a literal `u!` and /shares/{id} would not resolve.
  it.todo("share id is `u!` + base64url(url), with the `u!` outside the encoding");
});
