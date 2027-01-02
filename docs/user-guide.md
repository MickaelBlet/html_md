# User guide

## Open a wiki

These choices are on the start screen, and in the **Open** menu of the top bar.

- **Open folder**: choose a folder that contains Markdown files (`.md`). Sub-folders are included.
  - In Chrome, Edge and other Chromium browsers, the browser asks for permission to edit the files: **Save** then writes into the folder. The next time, **Reopen “folder”** opens it again.
  - In Firefox and Safari, the folder is read once. Changes stay in the page; use **Download .zip** (whole wiki) or the download button of a page.
- **Open .zip**: open a `.zip` file of the wiki (stored or deflated entries; not encrypted, not ZIP64). If every file is in one top folder, that folder is the wiki's name.
  - In Chromium browsers, **Save** writes the whole wiki back into the `.zip` file (files that are not already compressed are deflated), with a warning when it was changed by another program. **Reopen** opens it again.
  - In Firefox and Safari, the `.zip` is read once; use **Download .zip** to keep the changes.
- **Drop** a folder, a `.zip` file, or Markdown files, anywhere on the page.
- **New empty wiki** starts a wiki in the page, with one page.

The first page shown is `README.md`, `index.md` or `Home.md` at the root, otherwise the first page in alphabetical order.

### Open a wiki at launch

- **Last folder or .zip**: in Chromium browsers, when the permission was kept (**Allow on every visit**), the last folder or `.zip` opens by itself when the page loads. Otherwise, click **Reopen**.
- **From the address**, when the page is served over HTTP (not from a `file://` address): add `?wiki=` and the path or address of a `.zip` file or of a folder, relative to the page.
  - `index.html?wiki=my-wiki.zip`
  - `index.html?wiki=docs/my-wiki/`: the server must list the files of the folder (`python3 -m http.server`, nginx `autoindex`, Apache). For example, run `python3 -m http.server` in the folder that holds `index.html` and the wiki, then open `http://localhost:8000/index.html?wiki=my-wiki/`.
  - A page can be given after it: `index.html?wiki=my-wiki/#/guide/setup.md`.
  - The wiki is read once: use **Download .zip** to keep the changes.
- **With the launcher**: `scripts/open.sh <folder|file.zip>` (Linux, macOS; needs Python 3) or `scripts\open.bat <folder|file.zip>` (Windows; or drop the folder on `open.bat`) serves the wiki and `index.html` on this computer only (`localhost`), then opens the page with `?wiki=` in the browser. Press Ctrl+C to stop. `index.html` is the one next to the script or in its parent folder; another one can be given as the second argument: `open.bat C:\Users\me\Downloads\MyWiki C:\Users\me\Documents\index.html`.

![Start screen](images/welcome.png)

## Navigate

- The left panel lists the folders and pages; type in **Filter pages** to narrow it. Under the current page, its headings (included pages' headings too) link to each section; the section being read is highlighted. While editing, a click on a heading also puts the editor cursor on its line (on the include line for a heading of an included page), and the section highlighted is the one of the cursor. The ☰ button hides or shows the panel (on a phone, opens it).
- The location bar shows the current page; the browser's back and forward buttons work.
- **Linked from** (bottom) lists the pages that link to, or include, the current page.
- **Search** (Ctrl+K) looks in the names and the text of every page. Use ↑ ↓ and Enter.

![A page, with the page list and an included page](images/page.png)

![Search results](images/search.png)

The page list also shows the other files of the wiki (images, diagrams, attached files, in `images/` and `files/` for instance), after the pages of each folder. Open one to see it, with the pages that link to it, then rename, move, download or delete it from the page bar. To rename a page or a file in place, use the button shown when the pointer is over its name, or F2 on its entry: type the new name and press Enter (Escape cancels; a `/` moves it, relative to its folder; a file keeps its extension when it is left out, and the links to it are updated). To rename or move a whole folder, use the same button on its name: the links of the pages are updated so that each one keeps its target, and a message lists the pages changed first.

On a phone, the page list opens as a drawer from the ☰ button.

<img src="images/phone.png" alt="A page on a phone" width="300">

## Links

| Write | Goes to |
| --- | --- |
| `[[Page name]]` | The page with that name, wherever it is. Case, spaces, `-` and `_` do not matter. |
| `[[folder/page.md\|Label]]` | That page, shown as *Label*. |
| `[[Page#Heading]]` | A heading of that page. |
| `[Label](../other/page.md#heading)` | A standard Markdown link, relative to the current page. |
| `[Label](https://example.com)` | A web page, in a new tab. |
| `[Label](files/script.py)`, `[Label](LICENSE)` | Another file of the wiki, opened in the wiki (see below). |

A link to a page that does not exist is shown in red. Following it shows **Create this page**.

A file that is not a page opens in the wiki: an image or a diagram is shown, a text file (code, `.txt`, `.json`, `LICENSE`...) is shown as text, coloured by its extension. Any other file can be shown as text with **Open as text** (an image or a diagram too: **Show the file** goes back); **Download this file** downloads it.

![A text file opened in the wiki](images/file.png)

## Include a page

Write `![[page.md]]` alone on a line to show that page here, as a section. See [Include syntax](include-syntax.md) for all forms and rules.

When the pointer is over an included section, its file name and an **Edit** button appear at its top right.

## Edit

- **Edit** (Ctrl+E) shows the Markdown text beside the preview. On a phone, switch between **Write** and **Preview**.
- Changed pages are marked with ● in the page list and in the location bar.
- **Save** (Ctrl+S) writes every changed page into the folder (Chromium browsers). If a file was changed by another program since it was opened, you are asked before it is overwritten. Pages changed by another program are read again when you come back to the page, unless you changed them here.
- Without write access, Ctrl+S downloads the current page.

![Editor and live preview](images/edit.png)

The editor (CodeMirror) works like VS Code: line numbers, syntax colouring, several cursors, column selection, folding of sections, and the same shortcuts (on a Mac, Cmd instead of Ctrl). Each page keeps its own undo history while the wiki is open.

While you edit, the preview follows the cursor: each time the cursor moves or you type, the block being edited is shown level with it, even after scrolling away. A small mark in the left margin of the preview shows the line of the cursor. In a table, the cell of the cursor is highlighted. Scrolling the text scrolls the preview to the same place. Turn it off in the settings with **Preview follows the cursor**. **Preview on the left** swaps the editor and the preview.

The text of paragraphs and headings can also be typed directly in the preview: click it (it is outlined on hover) and type. Each change is written into the Markdown text, and the preview is drawn again when you click elsewhere. Links, images, maths, code and coloured text inside them are kept as they are: they can be deleted, not changed. Enter and formatting shortcuts do nothing there, pasted text is inserted as plain text, and Esc leaves the block. Code blocks can be typed in the preview too: there Enter starts a new line, Tab inserts four spaces and pasted text keeps its lines. Each cell of a table can be typed in as well (a `|` typed there is escaped), and so can the text of each list item (after its checkbox in a task list: the bullet, the number and the checkbox stay as they are). Quotes, diagrams and included pages are edited in the text only. Undo (Ctrl+Z) in the editor.

Editor shortcuts:

| Keys | Action |
| --- | --- |
| Enter in a list | Starts the next item; on an empty item, ends the list |
| Tab / Shift+Tab, Ctrl+] / Ctrl+[ | Indent / unindent the selected lines |
| Ctrl+B / Ctrl+I | Bold / italic (every selection) |
| Alt+Click, Ctrl+Alt+↑ / ↓ | Add a cursor |
| Shift+Alt+drag | Select a column |
| Ctrl+D | Select the word, then add its next occurrence (Ctrl+K Ctrl+D skips it) |
| Ctrl+Shift+L, Ctrl+F2 | Select every occurrence |
| Shift+Alt+I | A cursor at the end of each selected line |
| Ctrl+U / Esc | Undo the last cursor change / keep one cursor |
| Ctrl+L | Select the line (again: the next one) |
| Alt+↑ / ↓ | Move the lines |
| Shift+Alt+↑ / ↓ | Copy the lines above / below |
| Ctrl+Shift+K | Delete the lines |
| Ctrl+X / Ctrl+C without a selection | Cut / copy the line |
| Ctrl+Enter / Ctrl+Shift+Enter | New line below / above |
| Ctrl+/, Shift+Alt+A | Comment out (`<!-- -->`) |
| Ctrl+Shift+\\ | Go to the matching bracket |
| Ctrl+Shift+[ / ], Ctrl+K Ctrl+0 / Ctrl+K Ctrl+J | Fold / unfold the section, fold / unfold all |
| Ctrl+F, F3 / Shift+F3 | Find (`/re/` for a regular expression), next / previous match |
| Ctrl+H (Mac: Cmd+Alt+F) | Replace |
| Ctrl+G | Go to a line |
| Ctrl+P | Search the wiki |
| Ctrl+Space | Complete the target of a link |

Brackets and quotes close themselves, and typing one around a selection wraps it. Occurrences of the word under the cursor are highlighted. Typing `[[`, `![[`, `](` or `![](` lists the pages and files of the wiki (images only after `!`); type to filter, ↑ / ↓ and Enter to insert the target and close the link. The target is the file's relative path, extension included. Links and images that point to no page or file are underlined in red (hover for the missing path). Two or more spaces at the end of a line (a line break in Markdown) are shown as dots.

The toolbar above the text inserts formatting: bold, italic, heading (each click goes #, ##, ###, then none), link, wiki link, bulleted, numbered and task lists, quote, code, table and Mermaid diagram. The colour button (A) colours the selection: pick a colour of the palette, any colour, or ✕ to remove it. List and quote buttons apply to every selected line, or remove the marker when all lines have it.

### Images and files

- **Insert an image** / **Attach a file** (toolbar), **paste** an image (a screenshot, for instance), or **drop** files on the text: the files are added to the wiki and a link is inserted at the cursor.
- **Rename or move an image or a diagram**: the rename button shown when the pointer is over it (in page view and in the preview), or **Rename / move** when the file itself is open. Leave out the extension to keep it. Every link to the file in the pages is updated (Markdown links and images, `![[…]]`, HTML `src` / `href`, reference definitions; not inside code); with write access, save the changed pages afterwards. Before renaming, a message lists the pages whose links will be updated, and those whose links would point to another file or break (a link by name only, for instance).
- A `.drawio` file attached or dropped is shown as a diagram (see [draw.io diagrams](#drawio-diagrams)).
- Images and diagrams go into `images/`, other files into `files/`, beside the current page; names are cleaned (spaces become `-`) and numbered when taken.
- With write access, the files are written into the folder at once; otherwise they stay in the page (and in the browser with **Keep in this browser**), and are part of **Download .zip**.

### Diagrams

The diagram button opens the Mermaid editor: the source on the left, a live preview on the right. **Start from a template** offers flowchart, sequence, class, state, entity relationship, Gantt, pie and mind map diagrams. With the cursor inside a ` ```mermaid ` block, the editor opens that block and **Apply** replaces it; otherwise **Insert** adds a new block. Ctrl+Enter applies, Escape closes.

![Mermaid diagram editor](images/diagram-editor.png)

In page view, the pencil shown when the pointer is over a diagram opens the editor on that diagram, in the page it comes from (an included page too).

- **Source**: the same editor as the pages (line numbers, Mermaid colouring, VS Code shortcuts: Tab indents, Ctrl+/ comments out with `%%`, Ctrl+D, Ctrl+F…); the line of an error is highlighted. Buttons above it insert the usual statements of the current kind of diagram (node, link, participant, message, class, state, task…) below the cursor line; for a flowchart, a menu sets the direction.
- **Preview**: the wheel zooms, dragging moves the diagram; **−**, **+**, **Fit** (key 0) and **100 %** (key 1) are in the corner. When the source has an error, the last correct drawing stays, dimmed, under the message; click the message to select the faulty line.
- **On the diagram**: a click selects the element and its source; the nodes named on the cursor line are highlighted. A double-click (or F2) renames a node or a link label in place. In a flowchart, the selected node has a small toolbar: **Add linked node**, **Shape**, **Rename**, **Delete** (also the Delete key while its source is selected); Shift+drag from one node to another links them. Ctrl+Z undoes each change.

### draw.io diagrams

A `.drawio` (or `.dio`) file of the wiki is drawn in the page, offline, with the bundled draw.io viewer:

| Syntax | Result |
| --- | --- |
| `![[schema.drawio]]` | The diagram (its first page). |
| `![[schema.drawio#Page name]]`, `![[schema.drawio#2]]` | One page of the diagram, by name or number. |
| `![[schema.drawio\|400]]` | Fitted to a width in pixels. |
| `![Alt](schema.drawio)` | Also accepted. |

Opening the `.drawio` file itself (a link to it, for instance) shows the diagram. The diagram follows the light / dark theme. Web links in a diagram open in a new tab; relative links lead to wiki pages, like Markdown links. **Create or edit a diagram** with draw.io itself, opened over the page:

- **draw.io diagram** (editor toolbar): with the cursor on a line that shows a `.drawio` file, edits that diagram; otherwise asks for a name and creates `images/name.drawio` beside the page, then inserts `![[images/name.drawio]]` at the cursor on the first save.
- In page view (and in the preview), the pencil shown over a diagram edits it.
- Diagrams have a single page: the editor shows no page tabs or page menus, and only the first page of a file is kept when it is saved.
- In draw.io, **Save & Exit** writes the file (at once into the folder with write access) and refreshes the page; **Exit** or the close button leaves without saving.

The editor is loaded from `https://embed.diagrams.net/`, so it needs the internet, and the diagram being edited is handed to that page (draw.io runs in the browser and does not store it). To stay offline, serve draw.io on your network (for instance the `jgraph/drawio` Docker image) and enter its address under **draw.io editor** in the settings. Viewing diagrams never needs the internet. Files exported as `.drawio.svg` or `.drawio.png` are ordinary images.

## Manage pages

| Button | Action |
| --- | --- |
| **+** (left panel) | New page. Type a path such as `notes/ideas` to create folders. |
| Rename / move | Change the name or folder of the current page. Links pointing to it are not changed. For an image or a diagram, they are. |
| Download | Download the current page. |
| Delete | Delete the current page or file (from the folder too, with write access). The confirmation lists the pages whose links will break. |
| **Download .zip** | Download every file of the wiki. |

## Settings

The settings button, at the right end of the top bar:

![Settings menu](images/settings.png)

- **Language** and **Light / Dark theme**, remembered by the browser.
- **draw.io editor**: address of the draw.io used to edit diagrams (empty: `https://embed.diagrams.net/`).
- **Full-width pages** (no limit on the text width).
- **Show the .md extension**: page names in the page list, the breadcrumbs and the tab title keep their `.md`.
- **Open pages in the editor**: every page opened (link, page list, back and forward) is shown in edit mode, even after leaving it with **View**.
- Drag the border of the page list, or of the editor to resize it (or focus it and use ← →); double-click a border to reset it. **Reset the layout** restores every size and option. The layout is remembered by the browser.
- **Keep in this browser**: a wiki that was not opened with write access (Firefox, Safari, dropped files, new empty wiki) is stored in the browser with its changes, and comes back after a reload.
- **Clear browser storage**: erases the kept wiki and the last folder.

![Dark theme](images/dark.png)

## Markdown

The help button (?) lists the syntax. Supported: GitHub Flavored Markdown (tables, task lists — their checkboxes can be ticked in the preview, which writes `[x]` or `[ ]` into the page —, strikethrough, autolinks), footnotes, definition lists (`Term` then `: Definition`), `==highlight==`, `H~2~O` subscript and `X^2^` superscript (no unescaped space inside; `~a b~` stays struck through), GitHub emoji shortcodes (`:smile:`), custom heading ids (`## Title {#my-id}`, for links `#my-id` and includes `![[page.md#my-id]]`), code blocks coloured by language, ` ```mermaid ` diagrams, draw.io diagrams (`![[file.drawio]]`), `$…$` and `$$…$$` maths, coloured text, raw HTML (scripts are removed). Table columns are aligned with `:--`, `:-:` and `--:`; text, images and tables are centred or right-aligned with `<div align="center">`, `<p align="right">`, `<center>` or `style="text-align: center"` (leave a blank line after the opening tag for Markdown inside it).

![Code, maths and diagrams](images/features.png)

### Coloured text

`[text]{red}` colours the text between the brackets; it may hold other formatting and links: `[**warning:** see [[Setup]]]{orange}`. `[[Page]]{blue}` colours a wiki link.

| Colour | Syntax |
| --- | --- |
| [Red]{red}, [orange]{orange}, [yellow]{yellow}, [green]{green}, [blue]{blue}, [purple]{purple}, [gray]{gray} | `[text]{red}` … `[text]{gray}` (`grey` too); lighter in the dark theme |
| [Any colour]{#0a7a70} | `[text]{#0a7a70}` or `[text]{#0a7}`, the same in both themes |

An unknown colour name leaves the text as typed.
