import { afterEach, describe, expect, it, vi } from "vitest";
import { requestUrl, type RequestUrlParam } from "obsidian";
import { convert, ConvertError, lintSummary } from "./api";

const mockRequest = vi.mocked(requestUrl);

/** A requestUrl response with `body` as JSON (or raw text). */
function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status, headers, text, json, arrayBuffer: bytes.buffer.slice(0) };
}

const options = { markdown: "# Oi", template: "tufte", format: "docx", codeTheme: "github" };

afterEach(() => mockRequest.mockReset());

describe("lintSummary", () => {
  it("is empty when there is nothing to report", () => {
    expect(lintSummary(null)).toBe("");
    expect(lintSummary({ total: 0, rules: {} })).toBe("");
  });

  it("orders rules by count, highest first", () => {
    expect(lintSummary({ total: 9, rules: { ellipsis: 1, double_space: 6, dashes: 2 } })).toBe(
      "Fixed 9 things: 6 double spaces, 2 dashes, 1 ellipses."
    );
  });

  it("shows four rules and then says there is more", () => {
    const rules = { double_space: 5, dashes: 4, ellipsis: 3, smart_quotes: 2, symbols: 1 };
    const out = lintSummary({ total: 15, rules });
    expect(out).toBe("Fixed 15 things: 5 double spaces, 4 dashes, 3 ellipses, 2 straight quotes, and more.");
  });

  it("uses the singular for one fix", () => {
    expect(lintSummary({ total: 1, rules: { dashes: 1 } })).toBe("Fixed 1 thing: 1 dashes.");
  });

  it("turns an unknown rule id into words", () => {
    expect(lintSummary({ total: 2, rules: { foo_bar: 2 } })).toBe("Fixed 2 things: 2 foo bar.");
  });
});

describe("convert", () => {
  it("reads the lint report from the lowercase header", async () => {
    mockRequest.mockResolvedValueOnce(
      response(200, "bytes", { "x-docformat-lint": '{"total":3,"rules":{"dashes":3}}' })
    );
    const result = await convert(options);
    expect(result.lint?.total).toBe(3);
  });

  it("reads the lint report from the canonical-case header", async () => {
    mockRequest.mockResolvedValueOnce(
      response(200, "bytes", { "X-DocFormat-Lint": '{"total":2,"rules":{"dashes":2}}' })
    );
    expect((await convert(options)).lint?.total).toBe(2);
  });

  it("ignores a lint header that is not JSON", async () => {
    mockRequest.mockResolvedValueOnce(response(200, "bytes", { "x-docformat-lint": "{oops" }));
    expect((await convert(options)).lint).toBeNull();
  });

  it("surfaces the API's error message", async () => {
    mockRequest.mockResolvedValueOnce(response(413, { error: "x", message: "m" }));
    await expect(convert(options)).rejects.toThrow("m");
  });

  it("adds the request id as an error code when the API sends one", async () => {
    mockRequest.mockResolvedValueOnce(
      response(500, { error: "conversion_failed", message: "We could not convert this document.", request_id: "abc-123" })
    );
    const err = await convert(options).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConvertError);
    expect((err as ConvertError).requestId).toBe("abc-123");
    expect((err as ConvertError).message).toBe("We could not convert this document. Error code: abc-123");
  });

  it("leaves the message alone when there is no request id", async () => {
    mockRequest.mockResolvedValueOnce(response(400, { error: "document_too_complex", message: "Too deep." }));
    const err = await convert(options).catch((e: unknown) => e);
    expect((err as ConvertError).requestId).toBeUndefined();
    expect((err as ConvertError).message).toBe("Too deep.");
  });

  it("falls back to the status when the error body is not JSON", async () => {
    mockRequest.mockResolvedValueOnce(response(502, "<html>Bad gateway</html>"));
    await expect(convert(options)).rejects.toThrow("Server returned status 502");
  });

  it("sends markdown, format and code theme", async () => {
    mockRequest.mockResolvedValueOnce(response(200, "bytes"));
    await convert(options);
    const sent = JSON.parse((mockRequest.mock.calls[0][0] as RequestUrlParam).body as string);
    expect(sent).toMatchObject({ markdown: "# Oi", format: "docx", code_theme: "github" });
  });
});
