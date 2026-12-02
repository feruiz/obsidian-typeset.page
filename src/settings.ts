import { App, PluginSettingTab, Setting, normalizePath, type SettingDefinitionItem } from "obsidian";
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

/** The template picker's choices (shown only while {@link TEMPLATES_ENABLED} is on). */
const TEMPLATE_OPTIONS: Record<string, string> = {
  vignelli: "Vignelli — Sans-serif, minimalist",
  bringhurst: "Bringhurst — Serif, editorial",
  carter: "Carter — Serif, digital-first",
  knuth: "Knuth — Sans-serif, technical docs",
  tschichold: "Tschichold — Classical book typography",
  brockmann: "Brockmann — Swiss grid, bold & objective",
  frutiger: "Frutiger — Humanist, screen-first reading",
  spiekermann: "Spiekermann — Dense info-design reports",
  lubalin: "Lubalin — Expressive editorial display",
  tufte: "Tufte — Editorial report",
  word: "Word — Standard Word look",
  acmsmall: "ACM Small — Academic paper",
};

const FORMAT_OPTIONS: Record<string, string> = { docx: "DOCX (Word)", pdf: "PDF" };

const CODE_THEME_OPTIONS: Record<string, string> = {
  dracula: "Dracula — dark",
  github: "GitHub — light",
  none: "None — plain",
};

const TEMPLATE_DESC = "Typography template for exported documents";
const FORMAT_DESC = "Output format for the quick export command";
const CODE_THEME_DESC =
  "Syntax highlighting for fenced code blocks. A note's frontmatter code_theme overrides this.";
const OUTPUT_DIR_DESC = "Where to save exported files. Leave empty to save next to the note.";
const OUTPUT_DIR_PLACEHOLDER = "Same as note";

/** The output directory as stored: a normalized vault path, or "" for "next to the note". */
export function outputDirSetting(value: string): string {
  const dir = value.trim();
  return dir ? normalizePath(dir) : "";
}

function isSettingKey(key: string): key is keyof DocFormatterSettings {
  return Object.keys(DEFAULT_SETTINGS).includes(key);
}

export class DocFormatterSettingTab extends PluginSettingTab {
  plugin: DocFormatterPlugin;

  constructor(app: App, plugin: DocFormatterPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * The settings for Obsidian 1.13 and later, which renders them from this list and
   * indexes them for the settings search. Older versions call display() instead.
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    const items: SettingDefinitionItem[] = [];
    if (TEMPLATES_ENABLED) {
      items.push({
        name: "Template",
        desc: TEMPLATE_DESC,
        control: { type: "dropdown", key: "template", options: TEMPLATE_OPTIONS },
      });
    }
    items.push(
      {
        name: "Default format",
        desc: FORMAT_DESC,
        control: { type: "dropdown", key: "format", options: FORMAT_OPTIONS },
      },
      {
        name: "Code highlight theme",
        desc: CODE_THEME_DESC,
        control: { type: "dropdown", key: "codeTheme", options: CODE_THEME_OPTIONS },
      },
      {
        name: "Output directory",
        desc: OUTPUT_DIR_DESC,
        control: { type: "text", key: "outputDir", placeholder: OUTPUT_DIR_PLACEHOLDER },
      }
    );
    return items;
  }

  /**
   * Saves a setting changed in the 1.13+ settings. Goes through saveSettings() so
   * data.json keeps the plugin's other data, which the default would drop.
   */
  async setControlValue(key: string, value: unknown): Promise<void> {
    if (!isSettingKey(key) || typeof value !== "string") return;
    this.plugin.settings[key] = key === "outputDir" ? outputDirSetting(value) : value;
    await this.plugin.saveSettings();
  }

  /** The same settings for Obsidian versions older than 1.13. */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    if (TEMPLATES_ENABLED) {
      new Setting(containerEl)
        .setName("Template")
        .setDesc(TEMPLATE_DESC)
        .addDropdown((dropdown) =>
          dropdown
            .addOptions(TEMPLATE_OPTIONS)
            .setValue(this.plugin.settings.template)
            .onChange(async (value) => {
              this.plugin.settings.template = value;
              await this.plugin.saveSettings();
            })
        );
    }

    new Setting(containerEl)
      .setName("Default format")
      .setDesc(FORMAT_DESC)
      .addDropdown((dropdown) =>
        dropdown
          .addOptions(FORMAT_OPTIONS)
          .setValue(this.plugin.settings.format)
          .onChange(async (value) => {
            this.plugin.settings.format = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Code highlight theme")
      .setDesc(CODE_THEME_DESC)
      .addDropdown((dropdown) =>
        dropdown
          .addOptions(CODE_THEME_OPTIONS)
          .setValue(this.plugin.settings.codeTheme)
          .onChange(async (value) => {
            this.plugin.settings.codeTheme = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Output directory")
      .setDesc(OUTPUT_DIR_DESC)
      .addText((text) =>
        text
          .setPlaceholder(OUTPUT_DIR_PLACEHOLDER)
          .setValue(this.plugin.settings.outputDir)
          .onChange(async (value) => {
            this.plugin.settings.outputDir = outputDirSetting(value);
            await this.plugin.saveSettings();
          })
      );
  }
}
