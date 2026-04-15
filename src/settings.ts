import { App, PluginSettingTab, Setting } from "obsidian";
import type DocFormatterPlugin from "./main";

export interface DocFormatterSettings {
  template: string;
  format: string;
  apiUrl: string;
  outputDir: string;
}

export const DEFAULT_SETTINGS: DocFormatterSettings = {
  template: "vignelli",
  format: "docx",
  apiUrl: "https://api.docformat.dev",
  outputDir: "",
};

export class DocFormatterSettingTab extends PluginSettingTab {
  plugin: DocFormatterPlugin;

  constructor(app: App, plugin: DocFormatterPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Template")
      .setDesc("Typography template for exported documents")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("vignelli", "Vignelli — Sans-serif, minimalist")
          .addOption("bringhurst", "Bringhurst — Serif, editorial")
          .addOption("carter", "Carter — Serif, digital-first")
          .addOption("knuth", "Knuth — Sans-serif, technical docs")
          .setValue(this.plugin.settings.template)
          .onChange(async (value) => {
            this.plugin.settings.template = value;
            await this.plugin.saveSettings();
          })
      );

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
      .setName("Output directory")
      .setDesc(
        "Where to save exported files. Leave empty to save next to the note."
      )
      .addText((text) =>
        text
          .setPlaceholder("Same as note")
          .setValue(this.plugin.settings.outputDir)
          .onChange(async (value) => {
            this.plugin.settings.outputDir = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("API URL")
      .setDesc("Doc Formatter API endpoint (advanced)")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.apiUrl)
          .setValue(this.plugin.settings.apiUrl)
          .onChange(async (value) => {
            this.plugin.settings.apiUrl =
              value.trim() || DEFAULT_SETTINGS.apiUrl;
            await this.plugin.saveSettings();
          })
      );
  }
}
