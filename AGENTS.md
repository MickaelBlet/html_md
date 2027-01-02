# AGENTS.md

This file provides guidance to AI coding agents when working with code in this repository.

## Overview

`html_md_wiki` (formerly `html_md`): a client-side Markdown wiki shipped as one self-contained `index.html` (works offline from `file://`, files never uploaded). No framework, no npm dependencies, no test suite, no linter. Same conventions as the sibling projects `html_pdf` and `html_paint`.

## Commands

- Build: `scripts/build.sh` (Windows: `scripts\build.bat`) — regenerates the root `index.html` from `src/`. Run after every change in `src/`; never edit the root `index.html` by hand.
- Run: open `index.html` (or `src/index.html` for unbundled dev) in a browser, then open `docs/example-wiki/`, which exercises every feature (includes, loops, missing pages, diagrams, maths, images, a non-Markdown file).
- Launch on a wiki: `scripts/open.sh <folder|file.zip>` (Python 3) / `scripts\open.bat` (PowerShell): serves the wiki and `index.html` on localhost, opens `index.html?wiki=…`. Keep both in sync.
- Update a library: change its version in `tools/vendor.sh`, run it, update the versions in `README.md`.

## Build

`scripts/build.sh` and `scripts/build.bat` (PowerShell embedded after a marker) inline every `<link rel="stylesheet">` and `<script src>` of `src/index.html`, escaping `</script` and `<!--`. Keep both scripts in sync; their output must be byte-identical. Script order in `src/index.html` matters: vendor libs, then `i18n.js`, then `app.js`; all share the global scope. The draw.io viewer defines many globals (`mxUtils`, `Graph`, `lang`…): a top-level `let`/`const` of the same name in `i18n.js` / `app.js` breaks the page.

`tools/vendor.sh` downloads the pinned libraries from the npm registry into `src/vendor/` with their licence prepended, and inlines the KaTeX woff2 fonts into `katex.min.css` as data URIs.

## Architecture (`src/app.js`)

Single script, sectioned by `/* ---------- Name ---------- */` comments. State is described at the top of the file.

- **Files**: `files` (Map path → entry) holds every file of the wiki; Markdown files have `text` (current, `\n` line ends) and `base` (on disk / as loaded); dirty = `text !== base`. `wiki.kind` is `'fs'` (directory handle, writes with `createWritable`, `dirs` caches folder handles), `'zip'` (`.zip` file handle: files in memory like `'mem'`, `saveZip()` rewrites the whole archive; `wiki.touched` marks added/renamed/deleted files, set by `touch()`) or `'mem'` (folder input, `.zip` without handle, drop, empty wiki, kept wiki).
- **Routing**: `location.hash` = `#/path/page.md#anchor`; `onHash()` renders when the page changes, otherwise only scrolls.
- **Rendering**: `marked` with extensions (include block, wiki links, maths) produces placeholders; `DOMPurify` sanitises (a hook moves `img src` to `data-src` so nothing loads before paths are resolved); then DOM post-processing: `buildFile()` renders one file, extracts a section, `fixLinks()` resolves links/images relative to that file, and `includeNode()` recursively replaces include placeholders (cycle keys `path#section`, depth limit, heading shift). `render()` assigns GitHub-style heading ids on the assembled page, then `enrich()` runs KaTeX, highlight.js, Mermaid (cached by theme + source) and the draw.io viewer (`.drawio-ph` placeholders from `drawioPh()`).
- **Editor**: CodeMirror 5 (`cm`) with the `vscode` key map built in `app.js` on top of the sublime key map's commands; one `CodeMirror.Doc` per page in `docs` (`doc.path`). Toolbar code reads and writes through `edGet()` / `edSelect()` / `replaceRange()` (textarea-like offsets). The top page is rendered with hidden `<i class="ln" data-line>` markers before each block (`markLines`, marked `processAllTokens` hook); `previewY()` maps a source line to the preview for `followCursor()` and scroll sync.
- **Link resolution**: `resolvePage()` / `resolveFile()`: relative, then root, then unique name (`loose()` ignores case, spaces, `-`, `_`).
- **Backlinks / search** scan the texts with regexes (`linksOf()` caches per text).
- **Persistence**: preferences in `localStorage` (wrapped in try/catch: blocked under some `file://` setups); optional IndexedDB `html_md` store `kv`: `wiki` (kept 'mem' wiki) and `dir` (last directory handle). The storage keys (IndexedDB `html_md`, `localStorage` `html_md.*`) keep the old project name so that saved data survives the rename: do not change them.

## i18n (`src/i18n.js`)

- The English text is the lookup key. `TEXTS` rows are `[en, fr, de, es, it, pt, nl]`, in the order of `LANGS`.
- In JS use `t('English text', { var })` with `{var}` placeholders. Static texts and `title` / `aria-label` / `placeholder` attributes in `src/index.html` are translated automatically if their exact English text is in `TEXTS`.
- Any new UI string needs a full row in `TEXTS`. Avoid strings whose grammar depends on a number (`Pages: {n}`, not `{n} pages`).

## Conventions

- Code, comments and docs in English.
- Update `docs/user-guide.md`, `docs/include-syntax.md` and `CHANGELOG.md` (Keep a Changelog format) for user-visible changes.
- Bundled library versions and licences are listed in `README.md`; keep them in sync with `tools/vendor.sh`.
