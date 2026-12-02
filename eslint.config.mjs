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
]);
