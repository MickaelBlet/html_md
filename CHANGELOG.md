# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Links to files that are not pages (`[script](files/script.py)`, `[licence](LICENSE)`) open them in the wiki instead of downloading them: text files are shown as text, coloured by their extension; any other file, image or diagram can be shown as text with **Open as text**.
- Open a wiki from the page address when the page is served over HTTP: `index.html?wiki=my-wiki.zip`, or `?wiki=my-wiki/` for a folder listed by the server (`python3 -m http.server`, nginx `autoindex`, Apache).
- Launchers `scripts/open.sh` and `scripts/open.bat`: `open.bat <folder|file.zip>` serves the wiki and `index.html` on `localhost` and opens it in the browser.
- In Chromium browsers, the last folder or `.zip` opens by itself at launch when the browser kept its permission (**Allow on every visit**).
- While editing, a small mark in the left margin of the preview shows the line of the editor cursor; its height is one line of the block there (heading, paragraph, code...), or the height of an image, diagram, display maths or included page.
- While editing, the table cell of the editor cursor is highlighted in the preview.
- While editing, a click on a heading in the page list puts the editor cursor on its line, and the highlighted heading follows the cursor.
- Task list checkboxes can be ticked in the preview: `[ ]` / `[x]` is written into the page.
- Extended Markdown syntax (markdownguide.org cheat sheet): definition lists, `==highlight==`, `H~2~O` subscript, `X^2^` superscript, GitHub emoji shortcodes (`:smile:`, bundled gemoji data), custom heading ids (`## Title {#my-id}`).
- Rename a page or a file (image, diagram, attached file) in place from the page list: button shown on hover, or F2.
- Icons for folders and pages in the page list.
- Editable preview: while editing, the text of paragraphs, headings, list items, code blocks and table cells (also inside HTML blocks such as `<center>`) can be typed in the preview, and is written back into the Markdown (links, images, maths and code inside are kept as they are).
- Completion of link targets in the editor: typing `[[`, `![[`, `](` or `![](` (or Ctrl+Space) lists the pages, images and files of the wiki.
- Setting **Open pages in the editor**: every page opened is shown in edit mode.
- Setting **Show the .md extension**: page names in the page list, the breadcrumbs and the tab title keep their `.md`.
- Setting **Preview on the left**: swaps the editor and the preview.
- The editor underlines in red the links and images that point to no page or file.
- The editor shows as dots the spaces at the end of a line that make a line break.
- The page list shows the other files of the wiki (images, diagrams, attached files), to open, rename, move or delete them; an open image is shown, with the pages that link to it. Renaming or deleting a file first lists the pages whose links will be updated, or will point to another file or break.
- Rename or move a whole folder from the page list; the links to its files, and those of its pages, are updated.
- Online version on GitHub Pages: <https://mickaelblet.github.io/html_md_wiki/>.
- Browse a folder of Markdown files as a wiki: page tree with the headings of the current page, breadcrumbs, backlinks, full-text search.
- Wiki links `[[Page]]`, `[[path/page.md|Label]]`, `[[Page#Heading]]`; links to missing pages create them.
- Includes: `![[page.md]]`, `![[page.md#Heading]]`, `![[page.md|Title]]`, with heading levels shifted and loops detected.
- Editor (CodeMirror 5) with live preview (tabs on phones), list continuation, Tab indentation, Ctrl+B / Ctrl+I (pressed again on the same selection, they remove the bold / italic; `***x***` counts as both).
- VS Code shortcuts and selections in the editor: Alt+Click and Ctrl+Alt+↑ / ↓ add cursors, Shift+Alt+drag selects a column, Ctrl+D / Ctrl+Shift+L select occurrences, Alt+↑ / ↓ and Shift+Alt+↑ / ↓ move and copy lines, Ctrl+Shift+K, Ctrl+L, Ctrl+Enter, Ctrl+/, find (Ctrl+F) and replace (Ctrl+H), go to line (Ctrl+G), folding; line numbers, Markdown colouring, closing brackets, undo history per page.
- Preview that follows the cursor of the editor, and scrolls with it (setting *Preview follows the cursor*).
- Writing to the folder in Chromium browsers (File System Access API), with a warning when a file was changed by another program; other browsers keep changes in the page and download them as a `.zip`.
- New, rename / move and delete pages; new empty wiki; drop a folder or files on the page.
- Open a wiki from a `.zip` file (button on the start screen, or drop it on the page); in Chromium browsers, **Save** writes it back into the `.zip`.
- **Download .zip** deflates the files that are not already compressed.
- **Open** menu in the top bar: open a folder, reopen the last one, open a `.zip`, new empty wiki.
- Logo in the top bar, in place of the title; the name of the wiki is its tooltip.
- Optional storage of a wiki in the browser (IndexedDB); reopening the last folder.
- GitHub Flavored Markdown, footnotes, code colouring (highlight.js), diagrams (Mermaid), maths (KaTeX).
- Alignment: table columns (`:-:`, `--:`), and HTML `align="center|right"`, `<center>` and `text-align` styles, also around tables.
- Editor toolbar: bold, italic, heading, links, lists, quote, code, table.
- Coloured text: `[text]{red}` (red, orange, yellow, green, blue, purple, gray, adapted to the theme) or `[text]{#hex}`; `[[Page]]{blue}` colours a wiki link; colour menu in the editor toolbar.
- Images and files added from the toolbar, by pasting or by dropping them on the editor, stored in `images/` or `files/` beside the page, with a link inserted.
- Mermaid diagram editor with live preview and templates; edits the block under the cursor.
- Diagram editor: snippets for each kind of diagram, flowchart direction, zoom and pan, last good drawing kept on errors with the faulty line selectable, click to select the source, rename in place, and for flowcharts add linked node, change shape, delete and Shift+drag to link.
- Diagram editor source in CodeMirror: line numbers, Mermaid colouring, the faulty line highlighted, closing brackets, the VS Code shortcuts of the page editor (multiple cursors, Ctrl+/ comments with `%%`, find and replace…) and its own undo history.
- draw.io diagrams: `![[file.drawio]]`, one page with `#Page name` or `#2`, a width with `|400`, rendered offline by the bundled draw.io viewer (dark theme); `.drawio` files open as diagrams; links in diagrams open web pages in a new tab and wiki pages in place; creating and editing diagrams in draw.io opened over the page (editor toolbar button, pencil on diagrams) with pages turned off, saved into the wiki; draw.io address in the settings (default `https://embed.diagrams.net/`, or a self-hosted draw.io).
- Rename or move images and diagrams (button over them, or *Rename / move* on the file), with every link of the pages updated.
- Edit button on diagrams in page view, also for diagrams of included pages.
- Headings of the current page listed under it in the page list.
- Resizable page list and editor; the page list can be hidden; full-width pages; layout remembered.
- Light and dark themes; English, French, German, Spanish, Italian, Portuguese and Dutch.
- Screenshots in the user guide and the README (updated to the current interface, plus a text file opened in the wiki).
- Example wiki: a link to a non-Markdown file (`files/hello.py`).

### Changed

- The page's content security policy allows requests to its own server (`connect-src 'self'`, was `'none'`), for `?wiki=`; nothing is sent to other sites.

### Fixed

- The page list keeps its scroll position when another page is opened (it went back to the top).
