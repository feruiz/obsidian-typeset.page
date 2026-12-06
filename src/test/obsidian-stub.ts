// Runtime stand-in for the `obsidian` package in unit tests (it only ships
// .d.ts files). Just what src/ needs at import/run time — no behavior beyond
// holding constructor arguments. `requestUrl` is a mock each test configures.
import { vi } from "vitest";

export const requestUrl = vi.fn();

export class App {}

export class Plugin {
  app: unknown;
  manifest: unknown;
  constructor(app: unknown, manifest: unknown) {
    this.app = app;
    this.manifest = manifest;
  }
}

export class Modal {
  app: unknown;
  constructor(app: unknown) {
    this.app = app;
  }
}

export class PluginSettingTab {
  app: unknown;
  plugin: unknown;
  constructor(app: unknown, plugin: unknown) {
    this.app = app;
    this.plugin = plugin;
  }
}

export class Setting {}
export class Notice {
  constructor(_message?: string) {}
}
export class Menu {}
export class MenuItem {}
export class TAbstractFile {
  path = "";
}
export class TFile extends TAbstractFile {
  extension = "";
}
export class TFolder extends TAbstractFile {}

/** Obsidian's rule: the link path is the linktext minus any `#heading` / `#^block` subpath. */
export function getLinkpath(linktext: string): string {
  const hash = linktext.indexOf("#");
  return hash === -1 ? linktext : linktext.slice(0, hash);
}

/** Obsidian's rule, near enough: one forward slash between parts, none at either end. */
export function normalizePath(path: string): string {
  return path.replace(/[\\/]+/g, "/").replace(/^\/|\/$/g, "") || "/";
}

/** The tests run as the newest Obsidian. */
export function requireApiVersion(_version: string): boolean {
  return true;
}

/** Obsidian's helper, same output: standard padded base64. */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64");
}
