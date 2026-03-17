import { requestUrl } from "obsidian";

export interface ConvertOptions {
  markdown: string;
  template: string;
  format: string;
  apiUrl: string;
}

export interface ConvertResult {
  data: ArrayBuffer;
  filename: string;
}

export interface ApiError {
  error: string;
  message: string;
}

/**
 * Call the Doc Formatter API to convert markdown to DOCX/PDF.
 * Uses Obsidian's requestUrl to bypass CORS restrictions on desktop.
 */
export async function convert(options: ConvertOptions): Promise<ConvertResult> {
  const response = await requestUrl({
    url: `${options.apiUrl}/v1/convert`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-DocFormat-Client": "obsidian",
    },
    body: JSON.stringify({
      markdown: options.markdown,
      template: options.template,
      format: options.format,
    }),
    throw: false,
  });

  if (response.status !== 200) {
    let apiError: ApiError;
    try {
      apiError = JSON.parse(new TextDecoder().decode(response.arrayBuffer));
    } catch {
      apiError = {
        error: "unknown",
        message: `Server returned status ${response.status}`,
      };
    }
    throw new Error(apiError.message);
  }

  // Extract filename from Content-Disposition header
  const disposition = response.headers["content-disposition"] || "";
  const filenameMatch = disposition.match(/filename="?([^"]+)"?/);
  const filename = filenameMatch
    ? filenameMatch[1]
    : `document_${options.template}.${options.format}`;

  return {
    data: response.arrayBuffer,
    filename,
  };
}
