# Export Beautiful DOCX

The full Typeset Page export plugin for Obsidian (product page:
https://typeset.page). Exports the current note to a **beautifully typeset**
`.docx` or `.pdf`, choosing from a set of professional typography templates.

## What it does

- Adds a ribbon icon and commands to export the current note to **Word (`.docx`)**
  or **PDF**.
- Adds export actions to the right-click menu of Markdown files.
- Sends the note to the Typeset Page API, which renders it with the template you
  pick — carefully calibrated fonts, spacing, heading hierarchy, tables,
  blockquotes and syntax-highlighted code — into a polished document.
- Embedded and wikilink images are inlined automatically.
- Saves the file next to the note (or in a folder you configure).

## Settings

- **Template** — the typography template to render with (e.g. Vignelli,
  Bringhurst, Carter, Knuth, …).
- **Format** — `.docx` or `.pdf`.
- **Output directory** — where to save exports. Empty = next to the note.
- **API URL** — the Typeset Page endpoint (defaults to `https://api.typeset.page`).

## Build

```bash
npm install
npm run dev      # esbuild watch
npm run build    # typecheck + production bundle → main.js
```

Copy `main.js` and `manifest.json` into
`<vault>/.obsidian/plugins/docformatter/` to install manually.
