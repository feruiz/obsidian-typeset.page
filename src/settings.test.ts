import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, hasLegacyData, loadSettings } from "./settings";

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
  it("leaves out the removed OneDrive data and the export bookkeeping", () => {
    const settings = loadSettings({
      format: "pdf",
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

  it("is false for current data", () => {
    expect(hasLegacyData({ ...DEFAULT_SETTINGS, _exports: {} })).toBe(false);
  });
});
