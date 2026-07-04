import { Menu, MenuItem, Notice, Plugin, TAbstractFile, TFile, Modal, App, Setting } from "obsidian";
import { convert, lintSummary } from "./api";
import {
  DocFormatterSettings,
  DocFormatterSettingTab,
  DEFAULT_SETTINGS,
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

export default class DocFormatterPlugin extends Plugin {
  settings: DocFormatterSettings = DEFAULT_SETTINGS;
  private oneDriveTokens: OneDriveTokens | null = null;
  private pendingAuth: PendingAuth | null = null;

  async onload() {
    const stored = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
    const raw = stored._oneDriveTokens;
    this.oneDriveTokens = isValidTokens(raw) ? raw : null;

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
      callback: () => this.exportActiveNote(),
    });

    this.addCommand({
      id: "export-docx",
      name: "Export as DOCX",
      callback: () => this.exportActiveNote({ format: "docx" }),
    });

    this.addCommand({
      id: "export-pdf",
      name: "Export as PDF",
      callback: () => this.exportActiveNote({ format: "pdf" }),
    });

    this.addCommand({
      id: "export-with-options",
      name: "Export with options...",
      callback: () => this.showExportModal(),
    });

    this.addCommand({
      id: "sync-onedrive",
      name: "Sync to OneDrive",
      callback: () => this.syncActiveNote(),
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

  async loadSettings() {
    const stored = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
  }

  async saveSettings() {
    await this.saveData({
      ...this.settings,
      _oneDriveTokens: this.oneDriveTokens,
    });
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

  async syncActiveNote() {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("No active note to sync");
      return;
    }
    await this.syncFile(file);
  }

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
      new Notice("Configure Azure Client ID in Doc Formatter settings");
      return;
    }

    if (!this.oneDriveTokens) {
      new Notice("Connect OneDrive first in Doc Formatter settings");
      return;
    }

    const accessToken = await this.getAccessToken();
    if (!accessToken) {
      if (this.oneDriveTokens) {
        new Notice("Failed to refresh OneDrive token, please try again");
      } else {
        new Notice("OneDrive disconnected — reconnect in Doc Formatter settings");
      }
      return;
    }

    const notice = new Notice("Syncing to OneDrive…", 0);

    try {
      let markdown = await this.app.vault.read(file);
      markdown = await this.embedImages(markdown);

      const template =
        (cache?.frontmatter?.template as string | undefined) ||
        this.settings.template;

      const result = await convert({
        markdown,
        template,
        format: "docx",
        apiUrl: this.settings.apiUrl,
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
      console.error("Doc Formatter sync error:", error);
    }
  }

  // --- Export ---

  async exportActiveNote(
    overrides?: Partial<{ template: string; format: string }>
  ) {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("No active note to export");
      return;
    }
    await this.exportFile(file, overrides);
  }

  async exportFile(
    file: TFile,
    overrides?: Partial<{ template: string; format: string }>
  ) {
    if (file.extension !== "md") {
      new Notice("Not a Markdown file");
      return;
    }

    const template = overrides?.template || this.settings.template;
    const format = overrides?.format || this.settings.format;

    const notice = new Notice(`Exporting as ${format.toUpperCase()}...`, 0);

    try {
      let markdown = await this.app.vault.read(file);
      markdown = await this.embedImages(markdown);

      const result = await convert({
        markdown,
        template,
        format,
        apiUrl: this.settings.apiUrl,
        codeTheme: this.settings.codeTheme,
      });

      const outputDir = this.settings.outputDir
        ? this.settings.outputDir
        : file.parent?.path || "";

      const outputName = `${file.basename}_${template}.${format}`;
      const outputPath = outputDir ? `${outputDir}/${outputName}` : outputName;

      const existingFile = this.app.vault.getAbstractFileByPath(outputPath);
      if (existingFile instanceof TFile) {
        await this.app.vault.modifyBinary(existingFile, result.data);
      } else {
        await this.app.vault.createBinary(outputPath, result.data);
      }

      notice.hide();
      new Notice(`Exported: ${outputName}`);
      const summary = lintSummary(result.lint);
      if (summary) {
        new Notice(`✓ ${summary}`, 8000);
      }
    } catch (error) {
      notice.hide();
      const msg = error instanceof Error ? error.message : "Unknown error";
      new Notice(`Export failed: ${msg}`);
      console.error("Doc Formatter export error:", error);
    }
  }

  async embedImages(markdown: string): Promise<string> {
    const wikiRegex = /!\[\[([^\]|]+?)(?:\|[^\]]*?)?\]\]/g;
    const mdRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;

    let result = markdown;

    const wikiMatches = [...markdown.matchAll(wikiRegex)];
    for (const match of wikiMatches) {
      const filename = match[1].trim();
      const dataUri = await this.resolveImageToDataUri(filename);
      if (dataUri) {
        result = result.replace(match[0], `![](${dataUri})`);
      }
    }

    const mdMatches = [...result.matchAll(mdRegex)];
    for (const match of mdMatches) {
      const src = match[2].trim();
      if (src.startsWith("data:") || src.startsWith("http")) continue;
      const dataUri = await this.resolveImageToDataUri(src);
      if (dataUri) {
        result = result.replace(match[0], `![${match[1]}](${dataUri})`);
      }
    }

    return result;
  }

  private async resolveImageToDataUri(
    filename: string
  ): Promise<string | null> {
    const file = this.app.metadataCache.getFirstLinkpathDest(filename, "");
    if (!file || !(file instanceof TFile)) return null;

    try {
      const data = await this.app.vault.readBinary(file);
      const uint8 = new Uint8Array(data);
      let binary = "";
      for (let i = 0; i < uint8.length; i++) {
        binary += String.fromCharCode(uint8[i]);
      }
      const base64 = btoa(binary);

      const ext = file.extension.toLowerCase();
      const mime =
        ext === "png"
          ? "image/png"
          : ext === "jpg" || ext === "jpeg"
            ? "image/jpeg"
            : ext === "gif"
              ? "image/gif"
              : ext === "svg"
                ? "image/svg+xml"
                : "image/png";

      return `data:${mime};base64,${base64}`;
    } catch {
      console.warn(`Doc Formatter: Could not read image ${filename}`);
      return null;
    }
  }

  showExportModal() {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("No active note to export");
      return;
    }
    new ExportModal(this.app, this, file).open();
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
    contentEl.createEl("h3", { text: "Export Document" });
    contentEl.createEl("p", {
      text: this.file.basename,
      cls: "setting-item-description",
    });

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
          .setValue(this.template)
          .onChange((value) => {
            this.template = value;
          })
      );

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
          this.plugin.exportFile(this.file, {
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
