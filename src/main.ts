import { Menu, MenuItem, Notice, Plugin, Platform, TAbstractFile, TFile, TFolder, Modal, App, Setting, apiVersion, normalizePath, getLinkpath, requireApiVersion, arrayBufferToBase64, requestUrl, type ObsidianProtocolData } from "obsidian";
import { convert, ConvertError, lintSummary, type LintReport } from "./api";
import {
  authErrorMessage,
  createGoogleDoc,
  GoogleAuthError,
  googleAuthUrl,
  GoogleDocsError,
  newAuthState,
  OBSIDIAN_AUTH_ACTION,
  parseAuthAnswer,
  type AuthAnswer,
  type GoogleToken,
  type Http,
} from "./gdocs";
import { REQUEST_CHOOSER_URL, requestFormUrl, type RequestKind } from "./feedback";
import { embedAltText, isImageExtension, mimeForExtension, parseMarkdownImageDest } from "./images";
import { EmbeddedImage, imagesTooLargeMessage } from "./limits";
import { embedLogo, logoFailureMessage, LogoResult } from "./logo";
import { downloadFailureSummary, embedWebImages, WebImagesResult } from "./web-images";
import {
  DocFormatterSettings,
  DocFormatterSettingTab,
  DEFAULT_SETTINGS,
  hasLegacyData,
  loadSettings,
} from "./settings";

/** How many exported files we remember (oldest dropped first). */
const MAX_EXPORT_RECORDS = 200;

/** Stored `_exports`: output path → mtime right after our last write. */
function parseExportedMtimes(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [path, mtime] of Object.entries(value as Record<string, unknown>)) {
    if (typeof mtime === "number" && Number.isFinite(mtime)) out[path] = mtime;
  }
  return out;
}

/** A vault folder path from user input or `TFile.parent.path`; "" = vault root. */
function vaultDir(path: string): string {
  if (!path.trim()) return "";
  const p = normalizePath(path);
  return p === "/" ? "" : p;
}

/** The system Obsidian runs on, as people would name it in a bug report. */
function systemName(): string {
  if (Platform.isIosApp) return "iOS";
  if (Platform.isAndroidApp) return "Android";
  if (Platform.isMacOS) return "macOS";
  if (Platform.isWin) return "Windows";
  if (Platform.isLinux) return "Linux";
  return "unknown system";
}

/**
 * Downloads one web image for `embedWebImages`. `requestUrl` is Obsidian's own
 * network call: it works on mobile and isn't held to the browser's cross-site
 * rules.
 *
 * Known limits of `requestUrl`: it can't be aborted and it hands over the body
 * only once it is complete, so neither the timeout nor the size cap can stop a
 * download midway. The timeout stops the export waiting and the request goes
 * on in the background, within a cap on how many may (see `downloadAll` in
 * web-images.ts); the size is checked once the whole body is in memory, so a
 * host sending a huge file still costs that memory.
 */
async function requestImageBytes(url: string): Promise<ArrayBuffer> {
  const response = await requestUrl({ url, method: "GET", throw: false });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.arrayBuffer;
}

/**
 * Google's API through `requestUrl`, which works on mobile and isn't held to
 * the browser's cross-site rules.
 */
const googleHttp: Http = async (request) => {
  const { "Content-Type": contentType, ...headers } = request.headers;
  const response = await requestUrl({
    url: request.url,
    method: request.method,
    headers,
    contentType,
    body: request.body,
    throw: false,
  });
  return { status: response.status, text: response.text };
};

/** How long an export waits for the Google sign-in in the browser. */
const GOOGLE_SIGN_IN_WAIT_MS = 5 * 60_000;

/** `n` random bytes as hex. */
function randomHex(n: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The notice an export shows while it works. */
function exportingLabel(format: string): string {
  return format === "gdocs" ? "Exporting to Google Docs..." : `Exporting as ${format.toUpperCase()}...`;
}

/** `Report.docx` → `Report (2).docx`. */
function withCopyNumber(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${name.slice(0, dot)} (${n})${name.slice(dot)}`
    : `${name} (${n})`;
}

export default class DocFormatterPlugin extends Plugin {
  settings: DocFormatterSettings = DEFAULT_SETTINGS;
  /** Files this plugin wrote, so a re-export can overwrite them without asking. */
  private exportedMtimes: Record<string, number> = {};
  /** Notes with an export running (ignore a second click). */
  private exporting = new Set<string>();
  /**
   * The Google access token, in memory only: never written to the vault or the
   * device, gone when Obsidian closes, and valid for an hour at most.
   */
  private googleToken: GoogleToken | null = null;
  /** The Google sign-in this device is waiting for, matched by its state. */
  private pendingGoogleSignIn: { state: string; resolve: (answer: AuthAnswer | null) => void } | null = null;

  async onload() {
    const stored = ((await this.loadData()) as Record<string, unknown> | null) || {};
    this.settings = loadSettings(stored);
    this.exportedMtimes = parseExportedMtimes(stored._exports);
    // Rewriting data.json drops what removed features left there (such as a OneDrive sign-in token).
    if (hasLegacyData(stored)) await this.saveSettings();

    this.addCommand({
      id: "export-note",
      name: "Export current note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportFile(file);
        return true;
      },
    });

    this.addCommand({
      id: "export-docx",
      name: "Export as DOCX",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportFile(file, { format: "docx" });
        return true;
      },
    });

    this.addCommand({
      id: "export-pdf",
      name: "Export as PDF",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportFile(file, { format: "pdf" });
        return true;
      },
    });

    this.addCommand({
      id: "export-gdocs",
      name: "Export to Google Docs",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportFile(file, { format: "gdocs" });
        return true;
      },
    });

    this.addCommand({
      id: "disconnect-google",
      name: "Disconnect Google account",
      callback: () => void this.disconnectGoogle(),
    });

    // The Google sign-in comes back as obsidian://typeset-page-google?…,
    // handed on by typeset.page/google-auth.
    this.registerObsidianProtocolHandler(OBSIDIAN_AUTH_ACTION, (params) => this.onGoogleSignIn(params));

    this.addCommand({
      id: "export-with-options",
      name: "Export with options...",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) new ExportModal(this.app, this, file).open();
        return true;
      },
    });

    const requests: [RequestKind, string, string][] = [
      ["template", "ask-for-template", "Ask for a template"],
      ["feature", "ask-for-feature", "Ask for a feature"],
      ["problem", "report-problem", "Report a problem"],
    ];
    for (const [kind, id, name] of requests) {
      this.addCommand({ id, name, callback: () => this.openRequest(kind) });
    }

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;

        menu.addSeparator();

        menu.addItem((item: MenuItem) => {
          item
            .setTitle("Export as DOCX")
            .setIcon("file-output")
            .onClick(() => this.exportFile(file, { format: "docx" }));
        });

        menu.addItem((item: MenuItem) => {
          item
            .setTitle("Export as PDF")
            .setIcon("file-output")
            .onClick(() => this.exportFile(file, { format: "pdf" }));
        });

        menu.addItem((item: MenuItem) => {
          item
            .setTitle("Export to Google Docs")
            .setIcon("file-output")
            .onClick(() => this.exportFile(file, { format: "gdocs" }));
        });

        menu.addItem((item: MenuItem) => {
          item
            .setTitle("Export with options...")
            .setIcon("settings")
            .onClick(() => new ExportModal(this.app, this, file).open());
        });
      })
    );

    this.addSettingTab(new DocFormatterSettingTab(this.app, this));
  }

  /**
   * Opens a request form on GitHub in the browser, or the list of forms when no kind
   * is given. The problem form comes with the versions filled in; nothing is sent
   * until the person posts it.
   */
  openRequest(kind?: RequestKind) {
    const url = kind
      ? requestFormUrl(kind, {
          pluginVersion: this.manifest.version,
          obsidianVersion: apiVersion,
          system: systemName(),
        })
      : REQUEST_CHOOSER_URL;
    window.open(url);
  }

  async saveSettings() {
    await this.saveData({
      ...this.settings,
      _exports: this.exportedMtimes,
    });
  }

  /** Record a file we just wrote; re-inserting keeps the newest last. */
  private rememberExport(path: string, mtime: number) {
    delete this.exportedMtimes[path];
    this.exportedMtimes[path] = mtime;
    const paths = Object.keys(this.exportedMtimes);
    for (const old of paths.slice(0, Math.max(0, paths.length - MAX_EXPORT_RECORDS))) {
      delete this.exportedMtimes[old];
    }
  }

  /** First `Name (n).ext` in `dir` that doesn't exist yet. */
  private firstFreePath(dir: string, name: string): string {
    for (let n = 1; n < 10000; n++) {
      const candidate = withCopyNumber(name, n);
      const path = normalizePath(dir ? `${dir}/${candidate}` : candidate);
      if (!this.app.vault.getAbstractFileByPath(path)) return path;
    }
    throw new Error(`no free file name for ${name}`);
  }

  // --- Export ---

  async exportFile(file: TFile, overrides?: Partial<{ format: string }>) {
    if (this.exporting.has(file.path)) {
      new Notice("Export already in progress");
      return;
    }
    this.exporting.add(file.path);
    try {
      await this.runExport(file, overrides);
    } finally {
      this.exporting.delete(file.path);
    }
  }

  private async runExport(file: TFile, overrides?: Partial<{ format: string }>) {
    if (file.extension !== "md") {
      new Notice("Not a Markdown file");
      return;
    }

    const format = overrides?.format || this.settings.format;

    const notice = new Notice(exportingLabel(format), 0);

    try {
      // Sign in before the work, so a cancelled sign-in costs nothing.
      if (format === "gdocs") {
        notice.setMessage("Sign in to Google in your browser to continue...");
        await this.googleAccessToken();
        notice.setMessage(exportingLabel(format));
      }
      const source = await this.app.vault.read(file);
      // The logo first: it opens the document and takes its share of the
      // image limit before the web images fill what is left.
      const logo = await this.embedLogo(source, file.path);
      const vault = await this.embedImages(logo.markdown, file.path);
      // Web images only fill what the vault images leave of the image limit.
      const web = await this.embedWebImages(vault.markdown);
      const markdown = web.markdown;

      // Say which image is too big here, instead of a server error after
      // uploading megabytes. Counts every data URI in what would be sent, by
      // the server's rule, web images included. The text limit stays with the server.
      const tooLarge = imagesTooLargeMessage(markdown, [
        ...logo.embedded,
        ...vault.embedded,
        ...web.embedded,
      ]);
      if (tooLarge) {
        notice.hide();
        new Notice(`Export failed: ${tooLarge}`, 10000);
        return;
      }

      const result = await convert({
        markdown,
        format,
        codeTheme: this.settings.codeTheme,
      });

      if (format === "gdocs") {
        const url = await this.sendToGoogleDocs(result.data, file.basename);
        notice.hide();
        window.open(url);
        new Notice(`Opened in Google Docs: ${file.basename}`);
        this.reportExtras(result.lint, web.failed, logo.failed);
        return;
      }

      // A note at the vault root has parent path "/": treat it as "".
      const dir = vaultDir(this.settings.outputDir || file.parent?.path || "");

      const outputName = `${file.basename}.${format}`;
      const outputPath = normalizePath(dir ? `${dir}/${outputName}` : outputName);

      if (dir) {
        const folder = this.app.vault.getAbstractFileByPath(dir);
        if (!folder) {
          await this.app.vault.createFolder(dir);
        } else if (!(folder instanceof TFolder)) {
          notice.hide();
          new Notice("Export failed: the output directory is a file, not a folder");
          return;
        }
      }

      // Never replace a file we didn't write (e.g. the original Report.docx
      // next to Report.md): it isn't in Obsidian's file recovery.
      let target = outputPath;
      const existing = this.app.vault.getAbstractFileByPath(outputPath);
      if (
        existing instanceof TFile &&
        this.exportedMtimes[outputPath] !== existing.stat.mtime
      ) {
        const choice = await new OverwriteModal(this.app, outputName).choose();
        if (choice === "cancel") {
          notice.hide();
          return;
        }
        if (choice === "keep-both") target = this.firstFreePath(dir, outputName);
      }

      const current = this.app.vault.getAbstractFileByPath(target);
      if (current instanceof TFile) {
        await this.app.vault.modifyBinary(current, result.data);
      } else {
        await this.app.vault.createBinary(target, result.data);
      }
      const written = this.app.vault.getAbstractFileByPath(target);
      if (written instanceof TFile) {
        this.rememberExport(written.path, written.stat.mtime);
        await this.saveSettings();
      }
      const savedName = target.split("/").pop() ?? outputName;

      notice.hide();
      new Notice(`Exported: ${savedName}`);
      this.reportExtras(result.lint, web.failed, logo.failed);
    } catch (error) {
      notice.hide();
      const msg = error instanceof Error ? error.message : "Unknown error";
      // With an error code, keep the notice up long enough to copy or screenshot it.
      const withCode = error instanceof ConvertError && error.requestId !== undefined;
      new Notice(`Export failed: ${msg}`, withCode ? 20_000 : undefined);
      console.error("Typeset.page export error:", error);
    }
  }

  /** What the export fixed, and the images and logo it couldn't bring. */
  private reportExtras(lint: LintReport | null, failedImages: number, failedLogo: string | null) {
    const summary = lintSummary(lint);
    if (summary) {
      new Notice(`✓ ${summary}`, 8000);
    }
    const failed = downloadFailureSummary(failedImages);
    if (failed) {
      new Notice(failed, 8000);
    }
    if (failedLogo !== null) {
      new Notice(logoFailureMessage(failedLogo), 8000);
    }
  }

  // --- Google Docs ---

  /**
   * A Google access token: the one from this session while it lasts, or a new
   * sign-in in the browser. Google sends the answer to typeset.page/google-auth,
   * which opens Obsidian with it (onGoogleSignIn).
   */
  private async googleAccessToken(): Promise<string> {
    if (this.googleToken && this.googleToken.expiresAt > Date.now()) {
      return this.googleToken.accessToken;
    }
    this.googleToken = null;
    const state = newAuthState("obsidian", crypto.getRandomValues(new Uint8Array(16)));
    // A newer sign-in replaces one still waiting.
    this.pendingGoogleSignIn?.resolve(null);
    const answer = await new Promise<AuthAnswer | null>((resolve) => {
      this.pendingGoogleSignIn = { state, resolve };
      window.setTimeout(() => {
        if (this.pendingGoogleSignIn?.state === state) {
          this.pendingGoogleSignIn = null;
          resolve(null);
        }
      }, GOOGLE_SIGN_IN_WAIT_MS);
      window.open(googleAuthUrl(state));
    });
    if (!answer) throw new GoogleDocsError("Google sign-in did not finish. Try the export again.");
    if (!answer.ok) throw new GoogleDocsError(authErrorMessage(answer.error));
    this.googleToken = answer.token;
    return answer.token.accessToken;
  }

  /** The sign-in answer from typeset.page/google-auth. Anything we didn't ask for is ignored. */
  private onGoogleSignIn(params: ObsidianProtocolData) {
    const pending = this.pendingGoogleSignIn;
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string") fields[key] = value;
    }
    const answer = parseAuthAnswer(fields, Date.now());
    if (!pending || !answer || answer.state !== pending.state) return;
    this.pendingGoogleSignIn = null;
    pending.resolve(answer);
  }

  /** Creates the Google Doc; signs in once more if Google refused the token. */
  private async sendToGoogleDocs(docx: ArrayBuffer, name: string): Promise<string> {
    try {
      return await createGoogleDoc(googleHttp, await this.googleAccessToken(), docx, name, randomHex(16));
    } catch (error) {
      if (!(error instanceof GoogleAuthError)) throw error;
      this.googleToken = null;
      return await createGoogleDoc(googleHttp, await this.googleAccessToken(), docx, name, randomHex(16));
    }
  }

  /** Forgets the token and asks Google to withdraw this app's access. */
  async disconnectGoogle() {
    const token = this.googleToken?.accessToken;
    this.googleToken = null;
    if (token) {
      try {
        await requestUrl({
          url: `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`,
          method: "POST",
          contentType: "application/x-www-form-urlencoded",
          throw: false,
        });
      } catch {
        // Offline: the token still expires within the hour.
      }
    }
    new Notice(
      token
        ? "Google account disconnected."
        : "Not signed in to Google in this session. To remove access completely, open your Google Account's third-party connections."
    );
  }

  /**
   * Replaces each embedded image file (`![[x.png]]`, `![alt](x.png)`) with a
   * data URI. Only image files are read: embedded notes, PDFs and other
   * attachments and anything that doesn't resolve stay exactly as written
   * (the server renders them as text). Web addresses are left to
   * `embedWebImages`. `embedded` lists every image inlined (once per
   * occurrence) with its base64 size.
   *
   * A size survives as an alt-text suffix, the one form the engine reads:
   * `![[x.png|300]]` → `![|300](data:…)`, and `![alt|300](x.png)` keeps its
   * alt text as written. A caption (`![[x.png|legenda]]`) becomes the alt text.
   */
  async embedImages(
    markdown: string,
    sourcePath: string
  ): Promise<{ markdown: string; embedded: EmbeddedImage[] }> {
    const wikiRegex = /!\[\[([^\]|]+?)(?:\|([^\]]*?))?\]\]/g;
    const mdRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;

    type Embed = { start: number; end: number; linkpath: string; alt: string };
    const found: Embed[] = [];

    for (const m of markdown.matchAll(wikiRegex)) {
      const start = m.index ?? 0;
      // In a table Obsidian escapes the pipe: `![[x.png\|300]]`.
      const target = m[1].trim();
      const escapedPipe = m[2] !== undefined && target.endsWith("\\");
      found.push({
        start,
        end: start + m[0].length,
        linkpath: getLinkpath(escapedPipe ? target.slice(0, -1).trimEnd() : target),
        alt: embedAltText(m[2], escapedPipe),
      });
    }
    for (const m of markdown.matchAll(mdRegex)) {
      const dest = parseMarkdownImageDest(m[2]);
      if (dest === null) continue;
      const start = m.index ?? 0;
      found.push({ start, end: start + m[0].length, linkpath: dest, alt: m[1] });
    }

    // Splice by position (never `String.replace`, which would expand `$&` in
    // the alt text and hit the first identical occurrence, not this one).
    found.sort((a, b) => a.start - b.start);
    let out = "";
    let cursor = 0;
    let lastEnd = 0;
    const embedded: EmbeddedImage[] = [];
    for (const e of found) {
      if (e.start < lastEnd) continue; // overlaps an earlier match
      lastEnd = e.end;
      const image = await this.resolveImageToDataUri(e.linkpath, sourcePath);
      if (!image) continue;
      out += markdown.slice(cursor, e.start) + `![${e.alt}](${image.dataUri})`;
      cursor = e.end;
      embedded.push({ path: image.path, base64Length: image.base64Length });
    }
    return { markdown: out + markdown.slice(cursor), embedded };
  }

  /**
   * Resolves the frontmatter `logo` (a vault file, wikilink or web address)
   * and writes it back as a data URI: the server never reads a path nor
   * downloads anything. Vault files resolve like the note's images; web
   * addresses download like its web images. A logo that can't be used is
   * taken out and named in `failed`. Rules: logo.ts.
   */
  async embedLogo(markdown: string, sourcePath: string): Promise<LogoResult> {
    return embedLogo(
      markdown,
      (linkpath) => this.resolveImageToDataUri(linkpath, sourcePath),
      requestImageBytes
    );
  }

  /**
   * Downloads the web images the note shows (`![alt](https://…)`, size suffix
   * kept) and inlines them as data URIs. Only this device downloads: the
   * server never fetches an address. What fails stays as written and is
   * counted. Rules and limits: web-images.ts.
   */
  async embedWebImages(markdown: string): Promise<WebImagesResult> {
    return embedWebImages(markdown, requestImageBytes);
  }

  private async resolveImageToDataUri(
    linkpath: string,
    sourcePath: string
  ): Promise<{ dataUri: string; path: string; base64Length: number } | null> {
    const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
    if (!file || !(file instanceof TFile)) return null;
    // Decisive filter: a note, PDF or video is never read, let alone sent.
    if (!isImageExtension(file.extension)) return null;

    try {
      const base64 = arrayBufferToBase64(await this.app.vault.readBinary(file));
      return {
        dataUri: `data:${mimeForExtension(file.extension)};base64,${base64}`,
        path: file.path,
        base64Length: base64.length,
      };
    } catch {
      console.warn(`Typeset.page: Could not read image ${linkpath}`);
      return null;
    }
  }
}

type OverwriteChoice = "overwrite" | "keep-both" | "cancel";

/** Asks before replacing a file the last export didn't create. */
class OverwriteModal extends Modal {
  private fileName: string;
  private choice: OverwriteChoice = "cancel";
  private resolveChoice: ((choice: OverwriteChoice) => void) | null = null;

  constructor(app: App, fileName: string) {
    super(app);
    this.fileName = fileName;
  }

  /** Opens the modal; closing it without a choice counts as Cancel. */
  choose(): Promise<OverwriteChoice> {
    return new Promise((resolve) => {
      this.resolveChoice = resolve;
      this.open();
    });
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "File already exists" });
    contentEl.createEl("p", {
      text: `"${this.fileName}" already exists and was not created by the last export.`,
    });
    new Setting(contentEl)
      .addButton((btn) => {
        btn.setButtonText("Overwrite").onClick(() => this.pick("overwrite"));
        // setDestructive arrived in 1.13 and replaced setWarning; older versions get
        // the same red button from the class setWarning used to add.
        if (requireApiVersion("1.13.0")) btn.setDestructive();
        else btn.buttonEl.addClass("mod-warning");
      })
      .addButton((btn) =>
        btn
          .setButtonText("Keep both")
          .setCta()
          .onClick(() => this.pick("keep-both"))
      )
      .addButton((btn) =>
        btn.setButtonText("Cancel").onClick(() => this.pick("cancel"))
      );
  }

  private pick(choice: OverwriteChoice) {
    this.choice = choice;
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    this.resolveChoice?.(this.choice);
    this.resolveChoice = null;
  }
}

class ExportModal extends Modal {
  plugin: DocFormatterPlugin;
  file: TFile;
  format: string;

  constructor(app: App, plugin: DocFormatterPlugin, file: TFile) {
    super(app);
    this.plugin = plugin;
    this.file = file;
    this.format = plugin.settings.format;
  }

  onOpen() {
    const { contentEl } = this;
    this.titleEl.setText("Export document");
    contentEl.createEl("p", {
      text: this.file.basename,
      cls: "setting-item-description",
    });

    new Setting(contentEl)
      .setName("Format")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("docx", "DOCX")
          .addOption("pdf", "PDF")
          .addOption("gdocs", "Google Docs")
          .setValue(this.format)
          .onChange((value) => {
            this.format = value;
          })
      );

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("Export")
        .setCta()
        .onClick(() => {
          this.close();
          void this.plugin.exportFile(this.file, { format: this.format });
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}
