import { Menu, MenuItem, Notice, Plugin, TAbstractFile, TFile, TFolder, Modal, App, Setting, normalizePath, getLinkpath } from "obsidian";
import { convert, lintSummary } from "./api";
import { isImageExtension, mimeForExtension, parseMarkdownImageDest } from "./images";
import {
  DocFormatterSettings,
  DocFormatterSettingTab,
  DEFAULT_SETTINGS,
  TEMPLATES_ENABLED,
  effectiveTemplate,
} from "./settings";
import {
  OneDriveTokens,
  AuthError,
  generatePKCE,
  generateState,
  buildAuthUrl,
  exchangeCodeForTokens,
  refreshOneDriveTokens,
} from "./auth";
import { resolveSharingUrl, uploadDocx } from "./onedrive";

/** What `data.json` holds: the settings, the OneDrive tokens and the export mtimes. */
type StoredData = Partial<DocFormatterSettings> & {
  _oneDriveTokens?: unknown;
  _exports?: unknown;
};

interface PendingAuth {
  verifier: string;
  state: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

function isValidTokens(value: unknown): value is OneDriveTokens {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return (
    typeof t.accessToken === "string" &&
    typeof t.refreshToken === "string" &&
    typeof t.expiresAt === "number" &&
    typeof t.tenantId === "string"
  );
}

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

/** `Report.docx` → `Report (2).docx`. */
function withCopyNumber(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${name.slice(0, dot)} (${n})${name.slice(dot)}`
    : `${name} (${n})`;
}

export default class DocFormatterPlugin extends Plugin {
  settings: DocFormatterSettings = DEFAULT_SETTINGS;
  private oneDriveTokens: OneDriveTokens | null = null;
  private pendingAuth: PendingAuth | null = null;
  /** Files this plugin wrote, so a re-export can overwrite them without asking. */
  private exportedMtimes: Record<string, number> = {};
  /** Notes with an export running (ignore a second click). */
  private exporting = new Set<string>();

  async onload() {
    const stored = ((await this.loadData()) as StoredData | null) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
    const raw = stored._oneDriveTokens;
    this.oneDriveTokens = isValidTokens(raw) ? raw : null;
    this.exportedMtimes = parseExportedMtimes(stored._exports);

    // Handle OAuth callback from browser
    this.registerObsidianProtocolHandler(
      "oauth-callback",
      async (params) => {
        const code = params.code as string | undefined;
        const returnedState = params.state as string | undefined;

        if (!code || !this.pendingAuth) {
          new Notice("OneDrive auth: unexpected callback");
          return;
        }

        if (returnedState !== this.pendingAuth.state) {
          this.pendingAuth.reject(new Error("State mismatch — possible CSRF"));
          this.pendingAuth = null;
          return;
        }

        const { verifier, resolve, reject } = this.pendingAuth;
        this.pendingAuth = null;

        try {
          const tokens = await exchangeCodeForTokens(
            code,
            verifier,
            this.settings.azureClientId,
            "common"
          );
          await this.persistOneDriveTokens(tokens);
          new Notice("OneDrive connected ✓");
          resolve();
        } catch (err) {
          reject(err instanceof Error ? err : new Error("Auth failed"));
        }
      }
    );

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
      id: "export-with-options",
      name: "Export with options...",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) new ExportModal(this.app, this, file).open();
        return true;
      },
    });

    this.addCommand({
      id: "sync-onedrive",
      name: "Sync to OneDrive",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.syncFile(file);
        return true;
      },
    });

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
            .setTitle("Export with options...")
            .setIcon("settings")
            .onClick(() => new ExportModal(this.app, this, file).open());
        });

        const cache = this.app.metadataCache.getFileCache(file);
        if (cache?.frontmatter?.onedrive_url) {
          menu.addItem((item: MenuItem) => {
            item
              .setTitle("Sync to OneDrive")
              .setIcon("cloud-upload")
              .onClick(() => this.syncFile(file));
          });
        }
      })
    );

    this.addSettingTab(new DocFormatterSettingTab(this.app, this));
  }

  async saveSettings() {
    await this.saveData({
      ...this.settings,
      _oneDriveTokens: this.oneDriveTokens,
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

  // --- OneDrive auth ---

  isOneDriveConnected(): boolean {
    return this.oneDriveTokens !== null;
  }

  async connectOneDrive(): Promise<void> {
    if (!this.settings.azureClientId) {
      throw new Error("Azure Client ID not configured");
    }

    // Reject any in-flight auth before starting a new one
    if (this.pendingAuth) {
      this.pendingAuth.reject(new Error("Superseded by new auth attempt"));
      this.pendingAuth = null;
    }

    const pkce = await generatePKCE();
    const state = generateState();
    const authUrl = buildAuthUrl(
      this.settings.azureClientId,
      "common",
      pkce.challenge,
      state
    );

    return new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.pendingAuth = null;
        reject(new Error("Auth timeout (5 minutes)"));
      }, 300_000);

      this.pendingAuth = {
        verifier: pkce.verifier,
        state,
        resolve: () => {
          window.clearTimeout(timeout);
          resolve();
        },
        reject: (err) => {
          window.clearTimeout(timeout);
          reject(err);
        },
      };

      window.open(authUrl);
    });
  }

  async disconnectOneDrive(): Promise<void> {
    this.oneDriveTokens = null;
    await this.saveSettings();
    new Notice("OneDrive disconnected");
  }

  private async getAccessToken(): Promise<string | null> {
    if (!this.oneDriveTokens) return null;

    // Refresh if token expires within 5 minutes
    if (Date.now() > this.oneDriveTokens.expiresAt - 5 * 60 * 1000) {
      try {
        const refreshed = await refreshOneDriveTokens(
          this.oneDriveTokens,
          this.settings.azureClientId
        );
        await this.persistOneDriveTokens(refreshed);
      } catch (err) {
        if (err instanceof AuthError) {
          // Token truly revoked by the server — clear and require re-auth
          await this.persistOneDriveTokens(null);
        }
        // Transient network/server error — keep tokens, caller will show an error
        return null;
      }
    }

    return this.oneDriveTokens?.accessToken || null;
  }

  private async persistOneDriveTokens(
    tokens: OneDriveTokens | null
  ): Promise<void> {
    this.oneDriveTokens = tokens;
    await this.saveSettings();
  }

  // --- Sync ---

  async syncFile(file: TFile) {
    if (file.extension !== "md") {
      new Notice("Not a Markdown file");
      return;
    }

    const cache = this.app.metadataCache.getFileCache(file);
    const onedriveUrl = cache?.frontmatter?.onedrive_url as string | undefined;

    if (!onedriveUrl) {
      new Notice("Add onedrive_url to the note's frontmatter to sync");
      return;
    }

    if (!this.settings.azureClientId) {
      new Notice("Configure Azure Client ID in Compositor settings");
      return;
    }

    if (!this.oneDriveTokens) {
      new Notice("Connect OneDrive first in Compositor settings");
      return;
    }

    const accessToken = await this.getAccessToken();
    if (!accessToken) {
      if (this.oneDriveTokens) {
        new Notice("Failed to refresh OneDrive token, please try again");
      } else {
        new Notice("OneDrive disconnected — reconnect in Compositor settings");
      }
      return;
    }

    const notice = new Notice("Syncing to OneDrive…", 0);

    try {
      let markdown = await this.app.vault.read(file);
      markdown = await this.embedImages(markdown, file.path);

      const template = effectiveTemplate(
        (cache?.frontmatter?.template as string | undefined) ||
          this.settings.template
      );

      const result = await convert({
        markdown,
        template,
        format: "docx",
        codeTheme: this.settings.codeTheme,
      });

      const ref = await resolveSharingUrl(onedriveUrl, accessToken);
      await uploadDocx(ref, result.data, accessToken);

      notice.hide();
      new Notice("✓ Synced to OneDrive");
    } catch (error) {
      notice.hide();
      const msg = error instanceof Error ? error.message : "Unknown error";
      new Notice(`✗ Sync failed: ${msg}`);
      console.error("Compositor sync error:", error);
    }
  }

  // --- Export ---

  async exportFile(
    file: TFile,
    overrides?: Partial<{ template: string; format: string }>
  ) {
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

  private async runExport(
    file: TFile,
    overrides?: Partial<{ template: string; format: string }>
  ) {
    if (file.extension !== "md") {
      new Notice("Not a Markdown file");
      return;
    }

    const template = effectiveTemplate(
      overrides?.template || this.settings.template
    );
    const format = overrides?.format || this.settings.format;

    const notice = new Notice(`Exporting as ${format.toUpperCase()}...`, 0);

    try {
      let markdown = await this.app.vault.read(file);
      markdown = await this.embedImages(markdown, file.path);

      const result = await convert({
        markdown,
        template,
        format,
        codeTheme: this.settings.codeTheme,
      });

      // A note at the vault root has parent path "/": treat it as "".
      const dir = vaultDir(this.settings.outputDir || file.parent?.path || "");

      const outputName = TEMPLATES_ENABLED
        ? `${file.basename}_${template}.${format}`
        : `${file.basename}.${format}`;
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
      const summary = lintSummary(result.lint);
      if (summary) {
        new Notice(`✓ ${summary}`, 8000);
      }
    } catch (error) {
      notice.hide();
      const msg = error instanceof Error ? error.message : "Unknown error";
      new Notice(`Export failed: ${msg}`);
      console.error("Compositor export error:", error);
    }
  }

  /**
   * Replaces each embedded image file (`![[x.png]]`, `![alt](x.png)`) with a
   * data URI. Only image files are read: embedded notes, PDFs and other
   * attachments, remote URLs and anything that doesn't resolve stay exactly
   * as written (the server renders them as text).
   */
  async embedImages(markdown: string, sourcePath: string): Promise<string> {
    const wikiRegex = /!\[\[([^\]|]+?)(?:\|[^\]]*?)?\]\]/g;
    const mdRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;

    type Embed = { start: number; end: number; linkpath: string; alt: string };
    const found: Embed[] = [];

    for (const m of markdown.matchAll(wikiRegex)) {
      const start = m.index ?? 0;
      found.push({
        start,
        end: start + m[0].length,
        linkpath: getLinkpath(m[1].trim()),
        alt: "",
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
    for (const e of found) {
      if (e.start < lastEnd) continue; // overlaps an earlier match
      lastEnd = e.end;
      const dataUri = await this.resolveImageToDataUri(e.linkpath, sourcePath);
      if (!dataUri) continue;
      out += markdown.slice(cursor, e.start) + `![${e.alt}](${dataUri})`;
      cursor = e.end;
    }
    return out + markdown.slice(cursor);
  }

  private async resolveImageToDataUri(
    linkpath: string,
    sourcePath: string
  ): Promise<string | null> {
    const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
    if (!file || !(file instanceof TFile)) return null;
    // Decisive filter: a note, PDF or video is never read, let alone sent.
    if (!isImageExtension(file.extension)) return null;

    try {
      const data = await this.app.vault.readBinary(file);
      const uint8 = new Uint8Array(data);
      let binary = "";
      for (let i = 0; i < uint8.length; i++) {
        binary += String.fromCharCode(uint8[i]);
      }
      const base64 = btoa(binary);

      return `data:${mimeForExtension(file.extension)};base64,${base64}`;
    } catch {
      console.warn(`Compositor: Could not read image ${linkpath}`);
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
      .addButton((btn) =>
        btn
          .setButtonText("Overwrite")
          .setWarning()
          .onClick(() => this.pick("overwrite"))
      )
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
  template: string;
  format: string;

  constructor(app: App, plugin: DocFormatterPlugin, file: TFile) {
    super(app);
    this.plugin = plugin;
    this.file = file;
    this.template = plugin.settings.template;
    this.format = plugin.settings.format;
  }

  onOpen() {
    const { contentEl } = this;
    this.titleEl.setText("Export document");
    contentEl.createEl("p", {
      text: this.file.basename,
      cls: "setting-item-description",
    });

    if (TEMPLATES_ENABLED) {
      new Setting(contentEl)
        .setName("Template")
        .addDropdown((dropdown) =>
          dropdown
            .addOption("vignelli", "Vignelli")
            .addOption("bringhurst", "Bringhurst")
            .addOption("carter", "Carter")
            .addOption("knuth", "Knuth")
            .addOption("tschichold", "Tschichold")
            .addOption("brockmann", "Brockmann")
            .addOption("frutiger", "Frutiger")
            .addOption("spiekermann", "Spiekermann")
            .addOption("lubalin", "Lubalin")
            .addOption("tufte", "Tufte")
            .addOption("word", "Word")
            .addOption("acmsmall", "ACM Small")
            .setValue(this.template)
            .onChange((value) => {
              this.template = value;
            })
        );
    }

    new Setting(contentEl)
      .setName("Format")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("docx", "DOCX")
          .addOption("pdf", "PDF")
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
          void this.plugin.exportFile(this.file, {
            template: this.template,
            format: this.format,
          });
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}
