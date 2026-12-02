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
  azureClientId: string;
}

export const DEFAULT_SETTINGS: DocFormatterSettings = {
  template: LOCKED_TEMPLATE,
  format: "docx",
  codeTheme: "dracula",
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

    // --- OneDrive section ---
    new Setting(containerEl).setName("OneDrive sync").setHeading();
    containerEl.createEl("p", {
      text: 'Add onedrive_url to a note\'s frontmatter to enable syncing that note to a Word file on OneDrive. Requires an Azure App Registration with redirect URI "obsidian://oauth-callback" and scope "Files.ReadWrite offline_access".',
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("Azure client ID")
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

    containerEl.createEl("p", {
      text: isConnected
        ? "Status: Connected ✓"
        : "Status: Not connected",
      cls: "setting-item-description",
    });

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
            } catch {
              this.display();
            }
          });
        return btn;
      });
    }
  }
}
