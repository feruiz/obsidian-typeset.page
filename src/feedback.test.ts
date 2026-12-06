import { describe, expect, it } from "vitest";
import { REQUEST_CHOOSER_URL, requestFormUrl, versionsLine } from "./feedback";

const env = { pluginVersion: "0.1.4", obsidianVersion: "1.13.1", system: "Linux" };

describe("requestFormUrl", () => {
  it("opens the template form", () => {
    expect(requestFormUrl("template")).toBe(
      "https://github.com/feruiz/obsidian-typeset.page/issues/new?template=1-template.yml"
    );
  });

  it("opens the feature form without versions", () => {
    const url = new URL(requestFormUrl("feature", env));
    expect(url.searchParams.get("template")).toBe("2-feature.yml");
    expect(url.searchParams.has("versions")).toBe(false);
  });

  it("fills the versions field of the problem form", () => {
    const url = new URL(requestFormUrl("problem", env));
    expect(url.searchParams.get("template")).toBe("3-problem.yml");
    expect(url.searchParams.get("versions")).toBe("Plugin 0.1.4, Obsidian 1.13.1, Linux");
  });

  it("leaves versions out when it doesn't know them", () => {
    expect(new URL(requestFormUrl("problem")).searchParams.has("versions")).toBe(false);
  });
});

describe("versionsLine", () => {
  it("names the plugin, Obsidian and the system", () => {
    expect(versionsLine(env)).toBe("Plugin 0.1.4, Obsidian 1.13.1, Linux");
  });
});

it("points the chooser at the public repo's forms", () => {
  expect(REQUEST_CHOOSER_URL).toBe("https://github.com/feruiz/obsidian-typeset.page/issues/new/choose");
});
