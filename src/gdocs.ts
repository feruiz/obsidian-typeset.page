/**
 * Export to Google Docs, shared by the plugin and the site (web/src/lib/converter.ts
 * imports it): the Google sign-in link and its answer, and the upload that turns
 * the engine's `gdocs` .docx into a Google Doc in the person's Drive.
 *
 * Nothing here talks to the Typeset.page server. The access token goes from
 * Google to this device and from this device to Google, never anywhere else.
 * It is asked for the narrowest Drive permission (`drive.file`): the app sees
 * only the files it creates.
 *
 * No Obsidian or browser API: the caller passes its own HTTP function
 * (`requestUrl` in the plugin, `fetch` on the site).
 */

/** The Typeset.page OAuth client (type "Web application"). Public by design. */
export const GOOGLE_CLIENT_ID = "856121734108-vslkbikb1v2vc60bjbmvl4b7d8e56v5p.apps.googleusercontent.com";

/** Only the files this app creates. */
export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** The page Google sends the sign-in back to; it hands the token on (see web/src/pages/google-auth.astro). */
export const GOOGLE_REDIRECT_URI = "https://typeset.page/google-auth";

/** The Drive folder the documents go to, created on first use. */
export const DRIVE_FOLDER_NAME = "Typeset.page";

/** Where the sign-in answer goes next: back to Obsidian, or to the site's tab. */
export type AuthReturn = "obsidian" | "web";

/** The Obsidian link the sign-in page opens: `obsidian://typeset-page-google?...`. */
export const OBSIDIAN_AUTH_ACTION = "typeset-page-google";

/** The channel the sign-in page and the site's converter share. */
export const WEB_AUTH_CHANNEL = "typeset-page-google";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const FOLDER_MIME = "application/vnd.google-apps.folder";

/** A random state that also says where the answer goes (`obsidian.…`, `web.…`). */
export function newAuthState(to: AuthReturn, random: Uint8Array): string {
  const hex = Array.from(random, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${to}.${hex}`;
}

/** Where a state says the answer goes, or null for a state we didn't make. */
export function authReturnOf(state: string): AuthReturn | null {
  if (/^obsidian\.[0-9a-f]{32,}$/.test(state)) return "obsidian";
  if (/^web\.[0-9a-f]{32,}$/.test(state)) return "web";
  return null;
}

/**
 * Google's sign-in page. The token comes back in the address's fragment
 * (`response_type=token`), which browsers never send to a server, so no
 * secret is needed and the Typeset.page server never sees it.
 */
export function googleAuthUrl(state: string, redirectUri = GOOGLE_REDIRECT_URI): string {
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "token",
    scope: GOOGLE_SCOPE,
    state,
    include_granted_scopes: "true",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** A Google access token and when it stops working (ms since the epoch). */
export interface GoogleToken {
  accessToken: string;
  expiresAt: number;
}

export type AuthAnswer =
  | { ok: true; state: string; token: GoogleToken }
  | { ok: false; state: string; error: string };

/**
 * The sign-in answer from the fragment Google sends back (or the same fields
 * as an object, as the Obsidian link hands them). `now` is the current time
 * in ms. A token is considered gone a minute before Google says.
 */
export function parseAuthAnswer(fields: Record<string, string | undefined>, now: number): AuthAnswer | null {
  const state = fields.state;
  if (!state) return null;
  if (fields.error) return { ok: false, state, error: fields.error };
  const accessToken = fields.access_token;
  const seconds = Number(fields.expires_in);
  if (!accessToken || !Number.isFinite(seconds) || seconds <= 0) {
    return { ok: false, state, error: "invalid_response" };
  }
  return { ok: true, state, token: { accessToken, expiresAt: now + (seconds - 60) * 1000 } };
}

/** The fragment (`#a=1&b=2`, or without `#`) as fields. */
export function fragmentFields(fragment: string): Record<string, string> {
  const out: Record<string, string> = {};
  new URLSearchParams(fragment.replace(/^#/, "")).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/** What a sign-in that failed means for the person. */
export function authErrorMessage(error: string): string {
  if (error === "access_denied") return "Google sign-in was cancelled.";
  return `Google sign-in failed (${error}).`;
}

// === Drive upload ===

export interface HttpRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string | ArrayBuffer;
}

export interface HttpResponse {
  status: number;
  text: string;
}

/** The caller's HTTP: `requestUrl` in the plugin, `fetch` on the site. */
export type Http = (request: HttpRequest) => Promise<HttpResponse>;

/** Google refused the token (expired or revoked): sign in again and retry. */
export class GoogleAuthError extends Error {
  constructor() {
    super("Your Google sign-in has expired.");
    this.name = "GoogleAuthError";
  }
}

/** Any other Google failure, with a message for the person. */
export class GoogleDocsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleDocsError";
  }
}

/** The Google error's reason (`storageQuotaExceeded`…), if the body names one. */
function errorReason(text: string): string {
  try {
    const body = JSON.parse(text) as { error?: { errors?: { reason?: string }[]; status?: string } };
    return body.error?.errors?.[0]?.reason ?? body.error?.status ?? "";
  } catch {
    return "";
  }
}

async function call(http: Http, token: string, request: Omit<HttpRequest, "headers"> & { headers?: Record<string, string> }): Promise<unknown> {
  const response = await http({
    ...request,
    headers: { ...(request.headers ?? {}), Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) throw new GoogleAuthError();
  if (response.status < 200 || response.status >= 300) {
    const reason = errorReason(response.text);
    if (reason === "storageQuotaExceeded") {
      throw new GoogleDocsError("Your Google Drive is full, so the document could not be created.");
    }
    if (response.status === 403 && /accessNotConfigured|SERVICE_DISABLED/.test(reason)) {
      throw new GoogleDocsError("Google Drive is not available for this app right now. Please try again later.");
    }
    throw new GoogleDocsError(
      `Google Drive did not accept the document (status ${response.status}${reason ? `, ${reason}` : ""}).`
    );
  }
  try {
    return JSON.parse(response.text) as unknown;
  } catch {
    throw new GoogleDocsError("Google Drive sent an answer we could not read.");
  }
}

function idOf(body: unknown): string {
  const id = (body as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !id) throw new GoogleDocsError("Google Drive sent an answer we could not read.");
  return id;
}

/** The Typeset.page folder in the person's Drive: the one this app made, or a new one. */
export async function driveFolder(http: Http, token: string): Promise<string> {
  // drive.file sees only what this app created, so this finds our own folder.
  const query = `name = '${DRIVE_FOLDER_NAME}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const found = (await call(http, token, {
    url: `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1`,
    method: "GET",
  })) as { files?: { id?: string }[] };
  const existing = found.files?.[0]?.id;
  if (existing) return existing;
  return idOf(
    await call(http, token, {
      url: "https://www.googleapis.com/drive/v3/files?fields=id",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: FOLDER_MIME }),
    })
  );
}

/** A multipart/related body: the file's description, then the .docx. */
export function multipartBody(metadata: object, docx: ArrayBuffer, boundary: string): ArrayBuffer {
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${DOCX_MIME}\r\n\r\n`
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const out = new Uint8Array(head.length + docx.byteLength + tail.length);
  out.set(head, 0);
  out.set(new Uint8Array(docx), head.length);
  out.set(tail, head.length + docx.byteLength);
  return out.buffer;
}

/** The address that opens a Google Doc for editing. */
export function googleDocUrl(id: string): string {
  return `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
}

/**
 * Sends the engine's `gdocs` .docx to the person's Drive, asking Google to
 * convert it into a Google Doc, inside the Typeset.page folder. Returns the
 * address that opens it. Each export makes a new document.
 */
export async function createGoogleDoc(
  http: Http,
  token: string,
  docx: ArrayBuffer,
  name: string,
  boundary: string
): Promise<string> {
  const folder = await driveFolder(http, token);
  const metadata = { name: name.trim() || "Untitled", mimeType: GOOGLE_DOC_MIME, parents: [folder] };
  const created = await call(http, token, {
    url: "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
    method: "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body: multipartBody(metadata, docx, boundary),
  });
  return googleDocUrl(idOf(created));
}
