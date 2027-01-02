# html_md_wiki

A local web page to browse and edit a folder of Markdown files like a wiki: page tree, search, wiki links, backlinks, and pages included inside other pages.

Everything runs in the browser. Your files are never uploaded.

**[Open the wiki](https://mickaelblet.github.io/html_md_wiki/)** · **[Read the user guide](docs/user-guide.md)** · **[Include syntax](docs/include-syntax.md)**

![Editor and live preview](docs/images/edit.png)

## Getting started

Open <https://mickaelblet.github.io/html_md_wiki/> in a recent browser, or download `index.html` and double-click it. This single file contains everything (styles, scripts, libraries), so there is nothing to install and it works offline.

Click **Open folder** and choose a folder of `.md` files, or drop it on the page (a `.zip` of the wiki works too). To try it, open [`docs/example-wiki`](docs/example-wiki). Served over HTTP, the page can also open a wiki from its address: `index.html?wiki=my-wiki.zip` or `?wiki=my-wiki/`; `scripts/open.sh <folder|file.zip>` (Windows: `scripts\open.bat`) does it for a local folder.

| Browser | Opening a folder | Saving |
| --- | --- | --- |
| Chrome, Edge, Opera, Brave | Read and write access | **Save** (Ctrl+S) writes the changed files into the folder. |
| Firefox, Safari | Read only | Changes stay in the page: download the page or the whole wiki as a `.zip`. Tick **Keep in this browser** in the settings to find them again after closing the page. |

The interface is in English by default. French, German, Spanish, Italian, Portuguese and Dutch can be chosen in the settings menu.

## Features

| Feature | Details |
| --- | --- |
| Page tree | Folders, pages and other files (images, diagrams, attached files), filter box, rename in place (F2). A drawer on phones. |
| Wiki links | `[[Page name]]`, `[[folder/page.md\|Label]]`, `[[Page#Heading]]`, and standard relative Markdown links. A link to a missing page is red; following it offers to create the page. |
| Includes | `![[page.md]]` on its own line shows that page here as a section. `![[page.md#Heading]]` shows one section. [Details](docs/include-syntax.md). |
| draw.io | `![[schema.drawio]]` shows a diagram offline; create and edit diagrams in draw.io from the editor or the page. |
| Edit | Side-by-side editor and live preview that follows the cursor (tabs on phones). VS Code shortcuts and selections: several cursors, column selection, move / copy lines, find and replace, folding. Lists continue on Enter. Completion of link targets; text typed in the preview is written into the Markdown. |
| Pages | New page, rename / move, delete, download. Images and diagrams are renamed with their links updated. |
| Files | Links to other files of the wiki open them in the page: text files as coloured text, images and diagrams shown. |
| Navigation | Breadcrumbs, headings of the current page in the page list, *Linked from* box, browser back / forward. |
| Search | Ctrl+K, over the names and the text of every page. |
| Markdown | GitHub Flavored Markdown (tables, task lists, strikethrough), footnotes, definition lists, highlight, subscript / superscript, emoji shortcodes, custom heading ids, code colouring, Mermaid and draw.io diagrams, KaTeX maths, raw HTML (sanitised). |
| Export | The whole wiki as a `.zip`. |
| Themes | Light and dark, following the system until switched. |

## Limitations

- Writing to the folder needs a Chromium-based browser.
- Renaming a page does not update the links that point to it (the number of such pages is shown).
- Files and folders whose name starts with `.`, and `node_modules`, are ignored.
- Images referenced by a web address are loaded from the web, as in any Markdown viewer.
- Editing a draw.io diagram loads draw.io from `embed.diagrams.net` (internet needed), unless the settings point to a draw.io served locally. Viewing diagrams works offline.

## Development

The sources are in `src/`. `index.html` at the root is generated, so do not edit it directly. After a change, rebuild it (no dependencies):

```sh
scripts/build.sh      # Linux, macOS
scripts\build.bat     # Windows
```

| File | Role |
| --- | --- |
| `src/index.html` | Page structure |
| `src/style.css` | Styles, including the phone layout |
| `src/app.js` | Application code |
| `src/i18n.js` | Interface texts in every language |
| `src/vendor/` | Bundled libraries, downloaded by `tools/vendor.sh` |

To add a language, add its code and name to `LANGS` in `src/i18n.js`, then one translation to every row of `TEXTS`.

### Bundled libraries

| Library | Version | Licence |
| --- | --- | --- |
| [marked](https://github.com/markedjs/marked) | 18.4.5 | MIT |
| [marked-footnote](https://github.com/bent10/marked-extensions) | 1.4.0 | MIT |
| [gemoji](https://github.com/wooorm/gemoji) | 8.1.0 | MIT |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.5.2 | Apache 2.0 or MPL 2.0 |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.13.0 | BSD 3-Clause |
| [Mermaid](https://github.com/mermaid-js/mermaid) | 13.0.0 | MIT |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 0.19.5 | MIT |
| [CodeMirror](https://github.com/codemirror/codemirror5) | 5.65.21 | MIT |
| [draw.io viewer](https://github.com/jgraph/drawio) | 33.0.9 | Apache 2.0 |

## License

[MIT](LICENSE)
