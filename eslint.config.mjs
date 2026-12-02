import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  // Tests and their stub are excluded from tsconfig.json (they are never bundled
  // into the plugin), so the type-aware lint can't load them; `npm test` runs them.
  globalIgnores([
    "node_modules",
    "main.js",
    "esbuild.config.mjs",
    "vitest.config.ts",
    "src/**/*.test.ts",
    "src/test/**",
  ]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: { allowDefaultProject: ["eslint.config.*"] } },
    },
  },
  {
    // Downgraded, not disabled: the fix is to drop `builtin-modules` for
    // `builtinModules` from "node:module" in esbuild.config.mjs (a build-script
    // change, kept out of the review-guidelines pass).
    files: ["package.json"],
    rules: { "depend/ban-dependencies": "warn" },
  },
]);
