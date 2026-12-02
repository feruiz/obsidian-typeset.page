import { afterEach, describe, expect, it, vi } from "vitest";
import { requestUrl } from "obsidian";
import {
  AuthError,
  buildAuthUrl,
  generatePKCE,
  refreshOneDriveTokens,
  type OneDriveTokens,
} from "./auth";

const mockRequest = vi.mocked(requestUrl);
afterEach(() => {
  mockRequest.mockReset();
  vi.useRealTimers();
});

function base64url(bytes: ArrayBuffer): string {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function tokenResponse(status: number, json: unknown) {
  const text = JSON.stringify(json);
  const bytes = new TextEncoder().encode(text);
  return { status, json, text, headers: {}, arrayBuffer: bytes.buffer.slice(0) };
}

const tokens: OneDriveTokens = {
  accessToken: "old-access",
  refreshToken: "old-refresh",
  expiresAt: 0,
  tenantId: "common",
};

describe("generatePKCE", () => {
  it("derives the challenge as base64url(SHA-256(verifier))", async () => {
    const { verifier, challenge } = await generatePKCE();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    expect(challenge).toBe(base64url(digest));
    expect(verifier).not.toMatch(/[+/=]/);
    expect(challenge).not.toMatch(/[+/=]/);
  });
});

describe("buildAuthUrl", () => {
  it("asks for S256 and carries the state and the encoded redirect URI", () => {
    const url = buildAuthUrl("client", "common", "chal", "st4te");
    expect(url).toContain("code_challenge_method=S256");
    expect(url).toContain("state=st4te");
    expect(url).toContain(`redirect_uri=${encodeURIComponent("obsidian://oauth-callback")}`);
  });
});

describe("refreshOneDriveTokens", () => {
  it("keeps the old refresh token when the response has none", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    mockRequest.mockResolvedValueOnce(tokenResponse(200, { access_token: "new", expires_in: 60 }));
    const next = await refreshOneDriveTokens(tokens, "client");
    expect(next.accessToken).toBe("new");
    expect(next.refreshToken).toBe("old-refresh");
    expect(next.expiresAt).toBe(1_000_000 + 60_000);
  });

  it("treats a 400 as revoked credentials", async () => {
    mockRequest.mockResolvedValueOnce(tokenResponse(400, { error: "invalid_grant" }));
    await expect(refreshOneDriveTokens(tokens, "client")).rejects.toBeInstanceOf(AuthError);
  });

  it("treats a 500 as a transient failure", async () => {
    mockRequest.mockResolvedValueOnce(tokenResponse(500, { error: "server_error" }));
    const err = await refreshOneDriveTokens(tokens, "client").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AuthError);
  });

  // A rate limit or a timeout says nothing about the refresh token; treating
  // them as AuthError made main.ts delete the user's OneDrive connection.
  it.each([408, 429])("treats a %i as a transient failure, not revoked credentials", async (status) => {
    mockRequest.mockResolvedValueOnce(tokenResponse(status, { error: "slow_down" }));
    const err = await refreshOneDriveTokens(tokens, "client").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AuthError);
  });
});
