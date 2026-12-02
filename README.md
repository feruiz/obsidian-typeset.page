# Compositor

Turn Obsidian notes into well-typeset Word (`.docx`) and PDF documents.
Product page: https://typeset.page

## What it does

- Commands: **Export current note** (in your default format), **Export as DOCX**,
  **Export as PDF**, **Export with options...** and **Sync to OneDrive**.
- Right-click menu of Markdown files: **Export as DOCX**, **Export as PDF** and
  **Export with options...**, plus **Sync to OneDrive** on notes set up for it.
- Typesets headings with real Word styles (so the navigation pane and automatic
  table of contents work), tables, quotes, callouts, syntax-highlighted code, LaTeX
  math and Mermaid charts (bar, line and pie).
- Fixes common typography on the way out (straight quotes, dashes, double spaces
  and similar) and tells you what it fixed. Your note itself is never changed.
- Image files embedded in the note (`![[image.png]]` or `![](image.png)`) go into
  the document. Embedded notes, PDFs and other attachments do not.
- Saves the file inside your vault, next to the note or in a folder you choose.

## Settings

- **Default format**: `.docx` or `.pdf`, used by **Export current note**.
- **Code highlight theme**: Dracula, GitHub or none. A note's `code_theme`
  frontmatter overrides it.
- **Output directory**: where to save exports. Empty means next to the note.
- **OneDrive sync** (optional): **Azure Client ID** and a **Connect OneDrive**
  button. Add `onedrive_url` to a note's frontmatter to keep a Word copy of that
  note in OneDrive. You need your own Azure app registration with redirect URI
  `obsidian://oauth-callback` and the `Files.ReadWrite offline_access` scope.

## Privacy and network use

This plugin needs an internet connection. Documents are not built on your device:
the plugin sends the note to the Typeset Page API, which builds the document and
sends it back.

**What is sent, and when.** Only when you export or sync a note: the note's full
text, including its properties (frontmatter), and the image files embedded in it
(PNG, JPEG, GIF, SVG, WebP, BMP and AVIF), to `https://api.typeset.page` (hosted on
Amazon Web Services). Embedded notes, PDFs and other attachments are not sent, and
remote images (`http` or `https` links) are not downloaded or included. Nothing is
sent at startup, in the background, or for notes you don't export.

**What happens to your note.** It is processed in memory and discarded as soon as
the document is returned. It is not stored, not logged and not used for anything
else.

**What the server records.** For each conversion, a few technical facts and no
content: which app made the request, the output format, how long it took, the size
of the file, whether the note had a title and an author, and how many typographic
fixes were applied, by kind. If a conversion fails, the technical error message is
recorded. The server does not record your IP address, file names, or any identifier
for you or your device. These records are deleted automatically after 90 days.

**OneDrive (optional, off by default).** Only if you connect it: the plugin signs
in to your Microsoft account through `login.microsoftonline.com` and uploads the
`.docx` to the OneDrive file named in the note's `onedrive_url`, through
`graph.microsoft.com`. The sign-in tokens are stored in the plugin's data inside
your vault and go only to Microsoft. Typeset Page never receives them.

**No telemetry in the plugin.** The plugin itself collects nothing: no analytics,
no usage tracking, no device or installation identifier.

If you'd rather your notes never leave your device, don't use this plugin.

Full privacy policy: https://typeset.page/privacy

## Build

```bash
npm install
npm run dev      # esbuild watch
npm run build    # typecheck + production bundle → main.js
```

Copy `main.js` and `manifest.json` into
`<vault>/.obsidian/plugins/compositor/` to install manually.
