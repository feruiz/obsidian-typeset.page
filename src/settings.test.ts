import { describe, expect, it, vi } from "vitest";
import type { App, SettingDefinition, SettingDefinitionAction } from "obsidian";
import type DocFormatterPlugin from "./main";
import {
  DEFAULT_SETTINGS,
  DocFormatterSettingTab,
  hasLegacyData,
  loadSettings,
  outputDirSetting,
} from "./settings";

/** A settings tab over a stand-in plugin that records saves. */
function settingTab() {
  const plugin = { settings: { ...DEFAULT_SETTINGS }, saveSettings: vi.fn() };
  const tab = new DocFormatterSettingTab({} as App, plugin as unknown as DocFormatterPlugin);
  return { tab, plugin };
}

describe("loadSettings", () => {
  it("fills every setting with its default when data.json is empty", () => {
    expect(loadSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps the stored settings", () => {
    const stored = { format: "pdf", codeTheme: "github", outputDir: "Exports" };
    expect(loadSettings(stored)).toMatchObject(stored);
  });

  it("falls back to the default when a stored setting isn't a string", () => {
    expect(loadSettings({ format: 42, outputDir: null }).format).toBe(DEFAULT_SETTINGS.format);
  });

  // Saving writes `...settings`: a leftover key copied in here would be written back forever.
  it("leaves out the removed OneDrive and template data and the export bookkeeping", () => {
    const settings = loadSettings({
      format: "pdf",
      template: "old",
      azureClientId: "client",
      _oneDriveTokens: { accessToken: "a", refreshToken: "r", expiresAt: 0, tenantId: "t" },
      _exports: { "a.docx": 1 },
    });
    expect(Object.keys(settings).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  });
});

describe("hasLegacyData", () => {
  it("spots what the OneDrive sync left in data.json", () => {
    expect(hasLegacyData({ azureClientId: "" })).toBe(true);
    expect(hasLegacyData({ _oneDriveTokens: null })).toBe(true);
  });

  it("spots the template setting older versions saved", () => {
    expect(hasLegacyData({ ...DEFAULT_SETTINGS, template: "old" })).toBe(true);
  });

  it("is false for current data", () => {
    expect(hasLegacyData({ ...DEFAULT_SETTINGS, _exports: {} })).toBe(false);
  });
});

describe("outputDirSetting", () => {
  it("stores a blank directory as next to the note", () => {
    expect(outputDirSetting("   ")).toBe("");
  });

  it("stores a vault path normalized", () => {
    expect(outputDirSetting(" Exports/Word/ ")).toBe("Exports/Word");
  });
});

describe("settings for Obsidian 1.13+", () => {
  it("lists a control for each setting", () => {
    const keys = settingTab()
      .tab.getSettingDefinitions()
      .map((item) => (item as SettingDefinition).control?.key);
    expect(keys.filter(Boolean)).toEqual(["format", "codeTheme", "outputDir"]);
  });

  it("ends with a row that opens the request forms", () => {
    const { tab, plugin } = settingTab();
    const openRequest = vi.fn();
    (plugin as unknown as { openRequest: () => void }).openRequest = openRequest;
    const last = tab.getSettingDefinitions().at(-1) as SettingDefinitionAction;
    expect(last.name).toBe("Ask for a template, a feature or a fix");
    last.action({} as HTMLElement, 0);
    expect(openRequest).toHaveBeenCalledWith();
  });

  it("saves a change through the plugin, which keeps its other data", async () => {
    const { tab, plugin } = settingTab();
    await tab.setControlValue("format", "pdf");
    expect(plugin.settings.format).toBe("pdf");
    expect(plugin.saveSettings).toHaveBeenCalledOnce();
  });

  it("normalizes the output directory", async () => {
    const { tab, plugin } = settingTab();
    await tab.setControlValue("outputDir", " Exports/ ");
    expect(plugin.settings.outputDir).toBe("Exports");
  });

  it("ignores unknown keys and values that aren't text", async () => {
    const { tab, plugin } = settingTab();
    await tab.setControlValue("azureClientId", "client");
    await tab.setControlValue("toString", "x");
    await tab.setControlValue("format", 42);
    expect(plugin.settings).toEqual(DEFAULT_SETTINGS);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });
});
