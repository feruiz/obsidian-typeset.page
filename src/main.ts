import { Menu, MenuItem, Notice, Plugin, TAbstractFile, TFile, TFolder, Modal, App, Setting, normalizePath, getLinkpath, requireApiVersion } from "obsidian";
import { convert, ConvertError, lintSummary } from "./api";
import { isImageExtension, mimeForExtension, parseMarkdownImageDest } from "./images";
import {
  DocFormatterSettings,
  DocFormatterSettingTab,
  DEFAULT_SETTINGS,
  TEMPLATES_ENABLED,
  effectiveTemplate,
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

  async onload() {
    const stored = ((await this.loadData()) as Record<string, unknown> | null) || {};
    this.settings = loadSettings(stored);
    this.exportedMtimes = parseExportedMtimes(stored._exports);
    // Rewriting data.json drops what the removed OneDrive sync left there (a sign-in token).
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
      id: "export-with-options",
      name: "Export with options...",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) new ExportModal(this.app, this, file).open();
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
      })
    );

    this.addSettingTab(new DocFormatterSettingTab(this.app, this));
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
      // With an error code, keep the notice up long enough to copy or screenshot it.
      const withCode = error instanceof ConvertError && error.requestId !== undefined;
      new Notice(`Export failed: ${msg}`, withCode ? 20_000 : undefined);
      console.error("Typeset.page export error:", error);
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
