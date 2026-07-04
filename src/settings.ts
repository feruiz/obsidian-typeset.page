import { App, PluginSettingTab, Setting } from "obsidian";
import type DocFormatterPlugin from "./main";

export interface DocFormatterSettings {
  template: string;
  format: string;
  codeTheme: string;
  apiUrl: string;
  outputDir: string;
  azureClientId: string;
}

export const DEFAULT_SETTINGS: DocFormatterSettings = {
  template: "vignelli",
  format: "docx",
  codeTheme: "dracula",
  apiUrl: "https://api.docformat.dev",
  outputDir: "",
  azureClientId: "",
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
          .addOption("tschichold", "Tschichold — Classical book typography")
          .addOption("brockmann", "Brockmann — Swiss grid, bold & objective")
          .addOption("frutiger", "Frutiger — Humanist, screen-first reading")
          .addOption("spiekermann", "Spiekermann — Dense info-design reports")
          .addOption("lubalin", "Lubalin — Expressive editorial display")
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

    // --- OneDrive section ---
    containerEl.createEl("h3", { text: "OneDrive Sync" });
    containerEl.createEl("p", {
      text: 'Add onedrive_url to a note\'s frontmatter to enable syncing that note to a Word file on OneDrive. Requires an Azure App Registration with redirect URI "obsidian://oauth-callback" and scope "Files.ReadWrite offline_access".',
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("Azure Client ID")
      .setDesc(
        "Client ID from your Azure App Registration (public client / native)"
      )
      .addText((text) =>
        text
          .setPlaceholder("xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx")
          .setValue(this.plugin.settings.azureClientId)
          .onChange(async (value) => {
            this.plugin.settings.azureClientId = value.trim();
            await this.plugin.saveSettings();
          })
      );

    const isConnected = this.plugin.isOneDriveConnected();

    const statusEl = containerEl.createEl("p", {
      text: isConnected
        ? "Status: Connected ✓"
        : "Status: Not connected",
      cls: "setting-item-description",
    });
    if (isConnected) {
      statusEl.style.color = "var(--color-green)";
    }

    const connectSetting = new Setting(containerEl).setName(
      isConnected ? "OneDrive account" : "Connect account"
    );

    if (isConnected) {
      connectSetting.addButton((btn) =>
        btn
          .setButtonText("Disconnect")
          .setWarning()
          .onClick(async () => {
            await this.plugin.disconnectOneDrive();
            this.display();
          })
      );
    } else {
      connectSetting.addButton((btn) => {
        btn
          .setButtonText("Connect OneDrive")
          .setCta()
          .setDisabled(!this.plugin.settings.azureClientId)
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("Waiting for browser…");
            try {
              await this.plugin.connectOneDrive();
              this.display();
            } catch (err) {
              this.display();
            }
          });
        return btn;
      });
    }
  }
}
