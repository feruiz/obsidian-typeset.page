import { describe, expect, it } from "vitest";
import {
  authReturnOf,
  createGoogleDoc,
  fragmentFields,
  GOOGLE_SCOPE,
  GoogleAuthError,
  googleAuthUrl,
  GoogleDocsError,
  multipartBody,
  newAuthState,
  parseAuthAnswer,
  type HttpRequest,
  type HttpResponse,
} from "./gdocs";

const RANDOM = new Uint8Array(16).fill(171); // "ab" × 16

describe("auth state", () => {
  it("names where the answer goes", () => {
    const state = newAuthState("obsidian", RANDOM);
    expect(state).toBe(`obsidian.${"ab".repeat(16)}`);
    expect(authReturnOf(state)).toBe("obsidian");
    expect(authReturnOf(newAuthState("web", RANDOM))).toBe("web");
  });

  it("refuses a state we didn't make", () => {
    for (const state of ["", "obsidian.", "web.xyz", "other.abababababababababababababababab", `obsidian.${"ab".repeat(8)}`]) {
      expect(authReturnOf(state)).toBeNull();
    }
  });
});

describe("googleAuthUrl", () => {
  it("asks for the token in the fragment, with drive.file only", () => {
    const url = new URL(googleAuthUrl("web.abc"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("response_type")).toBe("token");
    expect(url.searchParams.get("scope")).toBe(GOOGLE_SCOPE);
    expect(url.searchParams.get("state")).toBe("web.abc");
    expect(url.searchParams.get("redirect_uri")).toBe("https://typeset.page/google-auth");
  });
});

describe("parseAuthAnswer", () => {
  it("reads the token from Google's fragment", () => {
    const fields = fragmentFields("#state=web.1&access_token=ya29.x&token_type=Bearer&expires_in=3599&scope=s");
    expect(parseAuthAnswer(fields, 1_000)).toEqual({
      ok: true,
      state: "web.1",
      token: { accessToken: "ya29.x", expiresAt: 1_000 + 3539 * 1000 },
    });
  });

  it("passes on a refusal", () => {
    expect(parseAuthAnswer({ state: "web.1", error: "access_denied" }, 0)).toEqual({
      ok: false,
      state: "web.1",
      error: "access_denied",
    });
  });

  it("treats a broken answer as an error, and no state as nothing", () => {
    expect(parseAuthAnswer({ state: "web.1", access_token: "t" }, 0)).toMatchObject({ ok: false });
    expect(parseAuthAnswer({ access_token: "t", expires_in: "3600" }, 0)).toBeNull();
  });
});

describe("multipartBody", () => {
  it("wraps the description and the file", () => {
    const docx = new TextEncoder().encode("PK-bytes").buffer;
    const text = new TextDecoder().decode(multipartBody({ name: "N" }, docx, "BB"));
    expect(text).toBe(
      '--BB\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"name":"N"}\r\n' +
        "--BB\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n" +
        "PK-bytes\r\n--BB--\r\n"
    );
  });
});

/** A fake Google: answers by URL, records the calls. */
function fakeGoogle(answers: ((r: HttpRequest) => HttpResponse | undefined)[]) {
  const calls: HttpRequest[] = [];
  const http = (request: HttpRequest): Promise<HttpResponse> => {
    calls.push(request);
    for (const answer of answers) {
      const response = answer(request);
      if (response) return Promise.resolve(response);
    }
    return Promise.resolve({ status: 500, text: "unexpected call" });
  };
  return { http, calls };
}

const folderList = (files: { id: string }[]) => (r: HttpRequest) =>
  r.method === "GET" && r.url.startsWith("https://www.googleapis.com/drive/v3/files?q=")
    ? { status: 200, text: JSON.stringify({ files }) }
    : undefined;
const upload = (r: HttpRequest) =>
  r.url.startsWith("https://www.googleapis.com/upload/") ? { status: 200, text: '{"id":"DOC1"}' } : undefined;

describe("createGoogleDoc", () => {
  const docx = new Uint8Array([80, 75]).buffer;

  it("converts into the existing Typeset.page folder and opens the doc", async () => {
    const { http, calls } = fakeGoogle([folderList([{ id: "F1" }]), upload]);
    const url = await createGoogleDoc(http, "tok", docx, "Report", "BB");
    expect(url).toBe("https://docs.google.com/document/d/DOC1/edit");
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.headers.Authorization).toBe("Bearer tok");
    const body = new TextDecoder().decode(calls[1].body as ArrayBuffer);
    expect(body).toContain('"mimeType":"application/vnd.google-apps.document"');
    expect(body).toContain('"parents":["F1"]');
    expect(body).toContain('"name":"Report"');
    expect(calls[1].headers["Content-Type"]).toBe("multipart/related; boundary=BB");
  });

  it("makes the folder the first time", async () => {
    const makeFolder = (r: HttpRequest) =>
      r.method === "POST" && r.url.startsWith("https://www.googleapis.com/drive/v3/files?fields=id")
        ? { status: 200, text: '{"id":"F2"}' }
        : undefined;
    const { http, calls } = fakeGoogle([folderList([]), makeFolder, upload]);
    await createGoogleDoc(http, "tok", docx, "  ", "BB");
    expect(JSON.parse(calls[1].body as string)).toEqual({
      name: "Typeset.page",
      mimeType: "application/vnd.google-apps.folder",
    });
    const body = new TextDecoder().decode(calls[2].body as ArrayBuffer);
    expect(body).toContain('"parents":["F2"]');
    expect(body).toContain('"name":"Untitled"');
  });

  it("asks to sign in again when Google refuses the token", async () => {
    const { http } = fakeGoogle([() => ({ status: 401, text: "{}" })]);
    await expect(createGoogleDoc(http, "old", docx, "R", "BB")).rejects.toBeInstanceOf(GoogleAuthError);
  });

  it("says when the Drive is full", async () => {
    const full = { error: { errors: [{ reason: "storageQuotaExceeded" }] } };
    const { http } = fakeGoogle([folderList([{ id: "F1" }]), () => ({ status: 403, text: JSON.stringify(full) })]);
    await expect(createGoogleDoc(http, "tok", docx, "R", "BB")).rejects.toThrow(/Drive is full/);
  });

  it("reports any other failure with its status", async () => {
    const { http } = fakeGoogle([() => ({ status: 503, text: "down" })]);
    const failure = createGoogleDoc(http, "tok", docx, "R", "BB");
    await expect(failure).rejects.toBeInstanceOf(GoogleDocsError);
    await expect(createGoogleDoc(http, "tok", docx, "R", "BB")).rejects.toThrow(/status 503/);
  });
});
