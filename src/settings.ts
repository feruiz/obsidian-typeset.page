import { App, PluginSettingTab, Setting, normalizePath, type SettingDefinitionItem } from "obsidian";
import type DocFormatterPlugin from "./main";

export interface DocFormatterSettings {
  format: string;
  codeTheme: string;
  outputDir: string;
}

export const DEFAULT_SETTINGS: DocFormatterSettings = {
  format: "docx",
  codeTheme: "dracula",
  outputDir: "",
};

/**
 * Keys older versions wrote to `data.json` that nothing reads any more: the removed
 * OneDrive sync's Azure client ID and its sign-in tokens, and the removed template
 * setting (the server decides the document's look).
 */
const LEGACY_KEYS = ["azureClientId", "_oneDriveTokens", "template"];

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

const FORMAT_OPTIONS: Record<string, string> = { docx: "DOCX (Word)", pdf: "PDF", gdocs: "Google Docs" };

const CODE_THEME_OPTIONS: Record<string, string> = {
  dracula: "Dracula — dark",
  github: "GitHub — light",
  none: "None — plain",
};

const FORMAT_DESC = "Output format for the quick export command";
const CODE_THEME_DESC =
  "Syntax highlighting for fenced code blocks. A note's frontmatter code_theme overrides this.";
const OUTPUT_DIR_DESC = "Where to save exported files. Leave empty to save next to the note.";
const OUTPUT_DIR_PLACEHOLDER = "Same as note";
const REQUESTS_NAME = "Ask for a template, a feature or a fix";
const REQUESTS_DESC =
  "Free while Typeset.page is in early development. Opens the request forms on GitHub in your browser.";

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
    return [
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
      },
      {
        name: REQUESTS_NAME,
        desc: REQUESTS_DESC,
        aliases: ["feedback", "bug", "issue", "request", "template"],
        action: () => this.plugin.openRequest(),
      },
    ];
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

    new Setting(containerEl)
      .setName(REQUESTS_NAME)
      .setDesc(REQUESTS_DESC)
      .addButton((button) => button.setButtonText("Open").onClick(() => this.plugin.openRequest()));
  }
}
