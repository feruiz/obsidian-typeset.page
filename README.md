# Typeset.page

Turn Obsidian notes into well-typeset Word (`.docx`), PDF and Google Docs documents.
Product page: https://typeset.page

## Early days: ask for what you need

Typeset.page has just launched, and what it becomes next depends on what you ask
for. Every request is free, and we read all of them:

- **A template.** Want your documents to look a certain way: your company's fonts
  and colours, a style guide you have to follow, a document you'd like to match?
  Describe it and we'll build it.
- **A feature.** Something in your notes that doesn't come out right, or something
  you wish the export did.
- **A problem.** An export that fails or looks wrong. Tell us and we'll fix it.
  A short sample note that shows the problem helps us fix it faster.

To ask, run **Ask for a template**, **Ask for a feature** or **Report a problem**
from the command palette, or use the button at the end of the plugin's settings.
They open the right form on GitHub in your browser. You can also
[open a request on GitHub](https://github.com/feruiz/obsidian-typeset.page/issues/new/choose)
directly.

## For AI agents

If you also work with an AI agent (Claude Code, Codex and others), install the
Typeset.page skill so it can make Word and PDF files too, with the same look:
`npx skills add feruiz/typeset-page-skill`.

## What it does

- Commands: **Export current note** (in your default format), **Export as DOCX**,
  **Export as PDF**, **Export to Google Docs** and **Export with options...**.
- Right-click menu of Markdown files: **Export as DOCX**, **Export as PDF**,
  **Export to Google Docs** and **Export with options...**.
- **Google Docs** (requires a Google account): the note becomes a Google Doc in your
  Google Drive, in a folder named Typeset.page, and opens in your browser. It keeps the
  same look, and Google Docs' own heading styles carry it, so what you type next matches.
  The first time in a session, you sign in to Google in your browser. The contents page
  lists the headings as links, without page numbers, and two-sided margins are not
  mirrored, because Google Docs has neither. Each export makes a new document.
  **Disconnect Google account** withdraws the access.
- Typesets headings with real Word styles (so the navigation pane and automatic
  table of contents work), tables, quotes, callouts, syntax-highlighted code, LaTeX
  math and Mermaid charts (bar, line and pie).
- Fixes common typography on the way out (straight quotes, dashes, double spaces
  and similar) and tells you what it fixed. Your note itself is never changed.
- Tables set themselves from their content: a column of numbers aligns right, and a
  last row that starts with Total, Subtotal, Sum or similar is drawn in bold with a
  rule above it. No syntax needed; `smart_tables: false` in the note's properties
  turns it off.
- Large figures, on request: with `compact_numbers: true`, numbers of one million or
  more are abbreviated (`$24,350,000,000` becomes `$24.4B`; in Portuguese,
  `R$ 24.000.000.000` becomes `R$ 24 bi`). Off by default.
- Image files embedded in the note (`![[image.png]]` or `![](image.png)`) go into
  the document, at the size you gave them in Obsidian (`![[image.png|300]]`,
  `![alt|300x200](image.png)`) or else at their own size, never wider than the
  page. Embedded notes, PDFs and other attachments do not.
- Images from the web (`![](https://…)`) go in too: the plugin downloads them when
  you export, keeping the size you gave them (`![|300](https://…)`). One that can't
  be downloaded stays in the document as its address, in plain text, and the plugin
  tells you how many. That happens with a broken link, a page instead of an image,
  no answer in 10 seconds, the 21st web image of a note and beyond, or an image that
  doesn't fit in what's left of the image limit.
- A cover page and a logo, from the note's properties:

  ```yaml
  cover: true                 # title, subtitle, author, date on a page of their own
  logo: "[[acme.png]]"        # or imagens/acme.png, or https://example.com/logo.png
  ```

  With `cover: true` the first page holds only the opening: the logo at the top, the
  title large in the top third, the subtitle under it, the author and date at the foot,
  and "CONFIDENTIAL" with `confidential: true`. It has no header or footer; the text
  starts on page 2, numbered "2 / N". A note without a title gets no cover. Without a
  cover, the logo sits small above the title. The logo keeps its proportions inside
  5 × 2.5 cm on the cover (3.5 × 1.2 cm above the title) and is never enlarged. It can
  be a file from your vault (a path from the vault root, a path relative to the note,
  or a wikilink) or a web address, which the plugin downloads like a web image. A logo
  that can't be found or downloaded doesn't stop the export: the document comes out
  without it and the plugin tells you. The document's accent colour (the cover's rule
  and the marks of a single-series chart) is taken from the logo, in Word and PDF;
  `accent_color: "#RRGGBB"` sets one instead, and `accent_color: none` keeps the
  default.
- A table of contents, with `toc: true` in the note's properties: the headings down
  to the third level, after the opening (or the cover), then a new page. In the PDF
  each entry links to its heading. In Word it is Word's own table of contents, already
  showing page numbers, which you update like any other.
- Page breaks: `\pagebreak`, `\newpage`, `<!-- pagebreak -->` or
  `<div style="page-break-after: always"></div>`, alone on a line, start a new page.
  Breaks in a row count as one, and no page comes out blank.
- Footnotes (`[^1]`) at the foot of the page, in Word and in PDF.
- The image limit: about 2 MB of images per note, vault and web ones together,
  the logo included.
  Images from your vault count first. If they alone go over the limit, the export
  stops before the note is sent and tells you which image is the largest.
- Saves the file inside your vault, next to the note or in a folder you choose.

## Settings

- **Default format**: `.docx` or `.pdf`, used by **Export current note**.
- **Code highlight theme**: Dracula, GitHub or none. A note's `code_theme`
  frontmatter overrides it.
- **Output directory**: where to save exports. Empty means next to the note.
- **Ask for a template, a feature or a fix**: opens the list of request forms on
  GitHub in your browser.

## Privacy and network use

This plugin needs an internet connection. Documents are not built on your device:
the plugin sends the note to the Typeset.page API, which builds the document and
sends it back.

**What is sent, and when.** Only when you export a note: the note's full
text, including its properties (frontmatter), and the image files embedded in it or
named as its `logo` (PNG, JPEG, GIF, SVG, WebP, BMP and AVIF), to `https://api.typeset.page` (hosted on
Amazon Web Services). Embedded notes, PDFs and other attachments are not sent. Nothing
is sent at startup, in the background, or for notes you don't export.

**Images from the web.** When you export a note that shows images from web addresses
(`![](https://…)`), the plugin downloads them from the sites that host them, the same
addresses Obsidian already loads to display the note, and sends them to the API with
the note, as it does with image files from your vault. Only images the note displays
are downloaded: an address inside a code block or a comment is not. A logo given by web
address in the note's properties (`logo: https://…`) is downloaded the same way. Only your
device downloads: the Typeset.page server never fetches an address.

**Exporting to Google Docs.** Only when you choose Google Docs: the plugin opens Google's
sign-in in your browser and asks for Google's narrowest Drive permission (`drive.file`),
which lets Typeset.page see and change only the files it creates. Google sends the answer
to `https://typeset.page/google-auth`, in the part of the address browsers never send to a
server, and that page opens Obsidian with it. The plugin then sends the document the API
built straight to your Google Drive (`googleapis.com`), into a folder named Typeset.page,
where Google turns it into a Google Doc, and opens it in your browser. The access is kept
in memory only, never written to your vault, and stops working within an hour or when
Obsidian closes. "Disconnect Google account" withdraws it.

**What happens to your note.** It is processed in memory and discarded as soon as
the document is returned. It is not stored, not logged and not used for anything
else.

**What the server records.** For each conversion, a few technical facts and no
content: which app made the request, the output format, how long it took, the size
of the file, whether the note had a title and an author, and how many typographic
fixes were applied, by kind. If a conversion fails, the technical error message is
recorded. The server does not record your IP address, file names, or any identifier
for you or your device. These records are deleted automatically after 90 days.

**No telemetry in the plugin.** The plugin itself collects nothing: no analytics,
no usage tracking, no device or installation identifier.

**Requests.** The request commands and the settings button only open a page on
GitHub in your browser; the plugin itself sends nothing. **Report a problem** fills
in the plugin version, the Obsidian version and your system (Windows, macOS, Linux,
iOS or Android) so you don't have to look them up. Those three go in the page's
address, so GitHub sees them when the page opens; nothing from your vault goes with
them. Nothing is posted until you submit the form, and you can edit or clear that
field first.

If you'd rather your notes never leave your device, don't use this plugin.

Full privacy policy: https://typeset.page/privacy

## Build

```bash
npm install
npm run dev      # esbuild watch
npm run build    # typecheck + production bundle → main.js
```

Copy `main.js` and `manifest.json` into
`<vault>/.obsidian/plugins/typeset-page/` to install manually.
