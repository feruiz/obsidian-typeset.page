import { requestUrl } from "obsidian";

/** Production Typeset.page API. Single, fixed endpoint — not user-configurable. */
const API_BASE_URL = "https://api.typeset.page";

/** What an export sends. The server decides the document's look. */
export interface ConvertOptions {
  markdown: string;
  format: string;
  /** Code-block highlight theme ("dracula" | "github" | "none").
   * A note's frontmatter `code_theme` overrides this. */
  codeTheme?: string;
}

export interface LintReport {
  total: number;
  rules: Record<string, number>;
}

export interface ConvertResult {
  data: ArrayBuffer;
  /** What the server's lint pass fixed (X-DocFormat-Lint header), if any. */
  lint: LintReport | null;
}

// Human labels for the stable rule ids the API reports.
const LINT_LABELS: Record<string, string> = {
  double_space: "double spaces",
  blank_lines: "extra blank lines",
  trailing_whitespace: "trailing spaces",
  unicode_whitespace: "odd whitespace characters",
  heading_space: "heading spacing",
  ellipsis: "ellipses",
  smart_quotes: "straight quotes",
  dashes: "dashes",
  list_punctuation: "list punctuation",
  space_before_punctuation: "spaces before punctuation",
  space_after_punctuation: "missing spaces after punctuation",
  number_format: "number formats",
  currency_spacing: "currency spacing",
  percent_spacing: "percent spacing",
  ordinal_indicator: "ordinal indicators",
  symbols: "symbol substitutions",
  section_mark_spacing: "section-mark spacing",
  multiplication_sign: "multiplication signs",
  non_breaking_space: "non-breaking spaces",
  accent_normalization: "combining accents",
  repeated_punctuation: "repeated punctuation",
  compact_numbers: "large numbers abbreviated",
};

/** "Fixed 14 things: 6 double spaces, 3 straight quotes…" (empty if none). */
export function lintSummary(lint: LintReport | null): string {
  if (!lint || lint.total === 0) return "";
  const parts = Object.entries(lint.rules)
    .sort(([, a], [, b]) => b - a)
    .map(([id, n]) => `${n} ${LINT_LABELS[id] || id.replace(/_/g, " ")}`);
  const shown = parts.slice(0, 4).join(", ");
  const more = parts.length > 4 ? ", and more" : "";
  const things = lint.total === 1 ? "thing" : "things";
  return `Fixed ${lint.total} ${things}: ${shown}${more}.`;
}

function parseLintHeader(headers: Record<string, string>): LintReport | null {
  const raw = headers["x-docformat-lint"] || headers["X-DocFormat-Lint"];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LintReport> | null;
    return typeof parsed?.total === "number" ? (parsed as LintReport) : null;
  } catch {
    return null;
  }
}

export interface ApiError {
  error: string;
  message: string;
  /** Sent on server-side failures. It finds the call's log line and identifies the call, not the person. */
  request_id?: string;
}

/** A failed conversion. `requestId` is the code support needs to find the failure in the logs. */
export class ConvertError extends Error {
  constructor(
    message: string,
    readonly requestId?: string
  ) {
    super(requestId ? `${message} Error code: ${requestId}` : message);
    this.name = "ConvertError";
  }
}

/**
 * Call the Typeset.page API to convert markdown to DOCX/PDF.
 * Uses Obsidian's requestUrl to bypass CORS restrictions on desktop.
 */
export async function convert(options: ConvertOptions): Promise<ConvertResult> {
  const response = await requestUrl({
    url: `${API_BASE_URL}/v1/convert`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-DocFormat-Client": "obsidian",
    },
    body: JSON.stringify({
      markdown: options.markdown,
      format: options.format,
      code_theme: options.codeTheme,
    }),
    throw: false,
  });

  if (response.status !== 200) {
    let apiError: ApiError;
    try {
      apiError = JSON.parse(new TextDecoder().decode(response.arrayBuffer)) as ApiError;
    } catch {
      apiError = {
        error: "unknown",
        message: `Server returned status ${response.status}`,
      };
    }
    const requestId = typeof apiError.request_id === "string" ? apiError.request_id : undefined;
    throw new ConvertError(apiError.message, requestId);
  }

  return {
    data: response.arrayBuffer,
    lint: parseLintHeader(response.headers),
  };
}
