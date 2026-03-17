import { Menu, MenuItem, Notice, Plugin, TAbstractFile, TFile, Modal, App, Setting } from "obsidian";
import { convert } from "./api";
import {
  DocFormatterSettings,
  DocFormatterSettingTab,
  DEFAULT_SETTINGS,
} from "./settings";

export default class DocFormatterPlugin extends Plugin {
  settings: DocFormatterSettings = DEFAULT_SETTINGS;

  async onload() {
    await this.loadSettings();

    // Quick export: uses default template + format from settings
    this.addCommand({
      id: "export-note",
      name: "Export current note",
      callback: () => this.exportActiveNote(),
    });

    // Export as DOCX (always DOCX regardless of setting)
    this.addCommand({
      id: "export-docx",
      name: "Export as DOCX",
      callback: () =>
        this.exportActiveNote({ format: "docx" }),
    });

    // Export as PDF (always PDF regardless of setting)
    this.addCommand({
      id: "export-pdf",
      name: "Export as PDF",
      callback: () =>
        this.exportActiveNote({ format: "pdf" }),
    });

    // Export with options modal
    this.addCommand({
      id: "export-with-options",
      name: "Export with options...",
      callback: () => this.showExportModal(),
    });

    // File menu (three-dot menu on each document)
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
      })
    );

    // Settings tab
    this.addSettingTab(new DocFormatterSettingTab(this.app, this));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /**
   * Export the currently active note (used by command palette).
   */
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

  /**
   * Export a specific file.
   */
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

      // Resolve vault images to base64 data URIs
      markdown = await this.embedImages(markdown);

      const result = await convert({
        markdown,
        template,
        format,
        apiUrl: this.settings.apiUrl,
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
    } catch (error) {
      notice.hide();
      const msg = error instanceof Error ? error.message : "Unknown error";
      new Notice(`Export failed: ${msg}`);
      console.error("Doc Formatter export error:", error);
    }
  }

  /**
   * Find all image references in markdown (both wikilink and standard)
   * and replace with base64 data URIs so the API can render them.
   */
  async embedImages(markdown: string): Promise<string> {
    // Match Obsidian wikilink images: ![[filename.png]] or ![[filename.png|alt]]
    const wikiRegex = /!\[\[([^\]|]+?)(?:\|[^\]]*?)?\]\]/g;
    // Match standard markdown images: ![alt](path)
    const mdRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;

    let result = markdown;

    // Process wikilink images
    const wikiMatches = [...markdown.matchAll(wikiRegex)];
    for (const match of wikiMatches) {
      const filename = match[1].trim();
      const dataUri = await this.resolveImageToDataUri(filename);
      if (dataUri) {
        result = result.replace(match[0], `![](${dataUri})`);
      }
    }

    // Process standard markdown images (relative paths only)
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

  /**
   * Resolve an image filename to a base64 data URI using the vault.
   */
  private async resolveImageToDataUri(
    filename: string
  ): Promise<string | null> {
    // Try to find the file in the vault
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

  /**
   * Show modal with template + format selection.
   */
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
