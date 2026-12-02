import { requestUrl } from "obsidian";

const REDIRECT_URI = "obsidian://oauth-callback";
const SCOPES = "Files.ReadWrite offline_access";

export interface PKCEPair {
  verifier: string;
  challenge: string;
}

/** Fields read from Microsoft's OAuth token endpoint response. */
interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export interface OneDriveTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  tenantId: string;
}

// Thrown when the auth server explicitly rejects credentials (4xx).
// Distinguishes "truly revoked" from transient network/server errors.
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

function base64urlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

export async function generatePKCE(): Promise<PKCEPair> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  // Slice to get a standalone ArrayBuffer (guards against pooled-buffer views)
  const verifierBuf = verifierBytes.buffer.slice(
    verifierBytes.byteOffset,
    verifierBytes.byteOffset + verifierBytes.byteLength
  );
  const verifier = base64urlEncode(verifierBuf);
  const challengeBytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  const challenge = base64urlEncode(challengeBytes);
  return { verifier, challenge };
}

export function generateState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  );
  return base64urlEncode(buf);
}

export function buildAuthUrl(
  clientId: string,
  tenantId: string,
  codeChallenge: string,
  state: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
  });
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${params}`;
}

export async function exchangeCodeForTokens(
  code: string,
  verifier: string,
  clientId: string,
  tenantId: string
): Promise<OneDriveTokens> {
  const response = await requestUrl({
    url: `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      scope: SCOPES,
    }).toString(),
    throw: false,
  });

  if (response.status !== 200) {
    const body = tryParseErrorBody(response.arrayBuffer);
    if (response.status >= 400 && response.status < 500) {
      throw new AuthError(`Token exchange rejected (${response.status}): ${body}`);
    }
    throw new Error(`Token exchange failed (${response.status}): ${body}`);
  }

  const json = response.json as TokenResponse;
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token as string,
    expiresAt: Date.now() + json.expires_in * 1000,
    tenantId,
  };
}

export async function refreshOneDriveTokens(
  tokens: OneDriveTokens,
  clientId: string
): Promise<OneDriveTokens> {
  const response = await requestUrl({
    url: `https://login.microsoftonline.com/${tokens.tenantId}/oauth2/v2.0/token`,
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      scope: SCOPES,
    }).toString(),
    throw: false,
  });

  if (response.status !== 200) {
    const body = tryParseErrorBody(response.arrayBuffer);
    // 408 (timeout) and 429 (rate limit) say nothing about the refresh token:
    // they are transient, so the caller keeps the user's connection.
    const transient = response.status === 408 || response.status === 429;
    if (response.status >= 400 && response.status < 500 && !transient) {
      throw new AuthError(`Token refresh rejected (${response.status}): ${body}`);
    }
    throw new Error(`Token refresh failed (${response.status}): ${body}`);
  }

  const json = response.json as TokenResponse;
  return {
    ...tokens,
    accessToken: json.access_token,
    refreshToken: json.refresh_token || tokens.refreshToken,
    expiresAt: Date.now() + json.expires_in * 1000,
  };
}

function tryParseErrorBody(buffer: ArrayBuffer): string {
  try {
    const text = new TextDecoder().decode(buffer);
    const json = JSON.parse(text) as { error?: string; error_description?: string };
    return json.error_description || json.error || text;
  } catch {
    return "";
  }
}
