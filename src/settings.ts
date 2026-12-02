import { App, PluginSettingTab, Setting, normalizePath } from "obsidian";
import type DocFormatterPlugin from "./main";

/**
 * Feature flag: whether the typography-template picker is exposed.
 *
 * While `false`, the template UI is hidden and the server ignores the requested
 * template: every export comes out in {@link LOCKED_TEMPLATE}. Flip to `true` (here and
 * in core/src/templates/mod.rs) to bring the picker back.
 */
export const TEMPLATES_ENABLED = false;

/**
 * The template the server actually renders with while {@link TEMPLATES_ENABLED} is off:
 * the API ignores the request's `template` field and uses this one. Mirrors
 * `LOCKED_TEMPLATE` in core/src/templates/mod.rs — change both together.
 */
export const LOCKED_TEMPLATE = "tufte";

/** The template an export should use, applying {@link TEMPLATES_ENABLED}. */
export function effectiveTemplate(requested: string): string {
  return TEMPLATES_ENABLED ? requested : LOCKED_TEMPLATE;
}

export interface DocFormatterSettings {
  template: string;
  format: string;
  codeTheme: string;
  outputDir: string;
}

export const DEFAULT_SETTINGS: DocFormatterSettings = {
  template: LOCKED_TEMPLATE,
  format: "docx",
  codeTheme: "dracula",
  outputDir: "",
};

/**
 * Keys older versions wrote to `data.json` that nothing reads any more: the removed
 * OneDrive sync's Azure client ID and its sign-in tokens.
 */
const LEGACY_KEYS = ["azureClientId", "_oneDriveTokens"];

/**
 * The settings in `data.json`: each known setting that holds a string, the default
 * otherwise. Other keys (the plugin's own bookkeeping, leftovers from removed
 * features) stay out, so saving the settings doesn't write them back.
 */
export function loadSettings(stored: Record<string, unknown>): DocFormatterSettings {
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(settings) as (keyof DocFormatterSettings)[]) {
    const value = stored[key];
    if (typeof value === "string") settings[key] = value;
  }
  return settings;
}

/** Whether `data.json` still holds data from a removed feature. */
export function hasLegacyData(stored: Record<string, unknown>): boolean {
  return LEGACY_KEYS.some((key) => key in stored);
}

export class DocFormatterSettingTab extends PluginSettingTab {
  plugin: DocFormatterPlugin;

  constructor(app: App, plugin: DocFormatterPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    if (TEMPLATES_ENABLED) {
      new Setting(containerEl)
        .setName("Template")
        .setDesc("Typography template for exported documents")
        .addDropdown((dropdown) =>
          dropdown
            .addOption("vignelli", "Vignelli — Sans-serif, minimalist")
            .addOption("bringhurst", "Bringhurst — Serif, editorial")
            .addOption("carter", "Carter — Serif, digital-first")
            .addOption("knuth", "Knuth — Sans-serif, technical docs")
            .addOption("tschichold", "Tschichold — Classical book typography")
            .addOption("brockmann", "Brockmann — Swiss grid, bold & objective")
            .addOption("frutiger", "Frutiger — Humanist, screen-first reading")
            .addOption("spiekermann", "Spiekermann — Dense info-design reports")
            .addOption("lubalin", "Lubalin — Expressive editorial display")
            .addOption("tufte", "Tufte — Editorial report")
            .addOption("word", "Word — Standard Word look")
            .addOption("acmsmall", "ACM Small — Academic paper")
            .setValue(this.plugin.settings.template)
            .onChange(async (value) => {
              this.plugin.settings.template = value;
              await this.plugin.saveSettings();
            })
        );
    }

    new Setting(containerEl)
      .setName("Default format")
      .setDesc("Output format for the quick export command")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("docx", "DOCX (Word)")
          .addOption("pdf", "PDF")
          .setValue(this.plugin.settings.format)
          .onChange(async (value) => {
            this.plugin.settings.format = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Code highlight theme")
      .setDesc(
        "Syntax highlighting for fenced code blocks. A note's frontmatter code_theme overrides this."
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("dracula", "Dracula — dark")
          .addOption("github", "GitHub — light")
          .addOption("none", "None — plain")
          .setValue(this.plugin.settings.codeTheme)
          .onChange(async (value) => {
            this.plugin.settings.codeTheme = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Output directory")
      .setDesc(
        "Where to save exported files. Leave empty to save next to the note."
      )
      .addText((text) =>
        text
          .setPlaceholder("Same as note")
          .setValue(this.plugin.settings.outputDir)
          .onChange(async (value) => {
            const dir = value.trim();
            this.plugin.settings.outputDir = dir ? normalizePath(dir) : "";
            await this.plugin.saveSettings();
          })
      );
  }
}
