'use strict';
/* Markdown wiki: browse and edit a folder of Markdown files, entirely in the page.

   wiki     { kind, name, dir?, zip?, top?, mtime?, touched? }
            kind 'fs': a folder opened with write access (File System Access API, Chromium);
            kind 'zip': a .zip file opened with a file handle (Chromium): read into memory, rewritten whole on save;
              top: folder of the .zip that holds the wiki ('' = none); touched: files added, renamed or deleted since the last save;
            kind 'mem': files read once (other browsers, empty or kept wiki), changes stay in the page.
   files    Map path -> entry. Paths are relative to the wiki root, separated by '/'.
   entry    { path, file?, handle?, url?, text?, base?, crlf?, mtime? }
            text: current Markdown text (Markdown files only, with \n line ends);
            base: text as on disk ('fs') or as loaded ('mem'), null for a page never written. Dirty when text !== base. */

const $ = id => document.getElementById(id);
const MD = /\.(md|markdown|mdown|mkd)$/i;
const IMG = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
const DIO = /\.(drawio|dio)$/i; // draw.io diagrams, drawn by the bundled viewer
const SKIP = new Set(['node_modules', '__pycache__']);
const MAX_DEPTH = 8;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let wiki = null;
const files = new Map();
const dirs = new Map(); // folder path ('' = root) -> FileSystemDirectoryHandle, 'fs' only
let current = null; // path of the page shown, which may not exist yet
let editing = false;
let pvEdit = null; // block of the preview being edited (see editablePreview)

/* ---------- Helpers ---------- */

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isHeading = el => /^H[1-6]$/.test(el.tagName);
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }
function dirOf(p) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
function baseName(p) { return p.slice(p.lastIndexOf('/') + 1); }
function pageName(p) { return baseName(p).replace(MD, ''); }
// Name of a page in the page list and the breadcrumbs: with its .md extension if the setting asks for it.
const shownName = p => document.body.classList.contains('ext') ? baseName(p) : pageName(p);
// Resolves rel against the folder dir; a leading '/' means the wiki root.
function joinPath(dir, rel) {
  const out = rel.startsWith('/') || !dir ? [] : dir.split('/');
  for (const s of rel.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return out.join('/');
}
// GitHub's heading ids: lower case, punctuation removed, spaces to hyphens.
function slug(text) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
}
const isDirty = e => e.text != null && e.text !== e.base;
const dirtyEntries = () => [...files.values()].filter(isDirty);
const unsaved = () => !!wiki && (dirtyEntries().length > 0 || !!wiki.touched);
const pages = () => [...files.keys()].filter(p => MD.test(p));

let statusTimer = 0;
function status(msg, bad = false) {
  const s = $('status');
  s.textContent = msg;
  s.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => s.classList.remove('show'), bad ? 6000 : 2500);
}
function fail(e) {
  if (e?.name === 'AbortError') return;
  console.error(e);
  status(t('Error: {message}', { message: e?.message || String(e) }), true);
}
function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/* ---------- Link resolution ---------- */

// Finds the Markdown page a link points to: relative to the linking page, then from the root,
// then, like a wiki, the only page with that name anywhere (the shortest path when several match).
function resolvePage(target, from) {
  target = target.trim();
  if (!target) return from;
  const bases = target.startsWith('/') ? [''] : [dirOf(from || ''), ''];
  for (const b of bases) {
    const p = joinPath(b, target);
    for (const c of p ? [p, p + '.md', p + '/README.md', p + '/index.md'] : ['README.md', 'index.md'])
      if (MD.test(c) && files.has(c)) return c;
  }
  if (target.includes('/')) return null;
  const name = loose(target);
  const hits = pages().filter(p => loose(baseName(p)) === name);
  return hits.sort((a, b) => a.length - b.length)[0] ?? null;
}
// "Getting started", "getting-started.md" and "Getting_Started" name the same page.
const loose = name => name.replace(MD, '').toLowerCase().replace(/[\s_-]+/g, '-');
// Same for any file (images, PDFs...).
function resolveFile(target, from) {
  target = target.trim();
  for (const b of target.startsWith('/') ? [''] : [dirOf(from || ''), '']) {
    const p = joinPath(b, target);
    if (files.has(p)) return p;
  }
  if (target.includes('/')) return null;
  const hits = [...files.keys()].filter(p => baseName(p).toLowerCase() === target.toLowerCase());
  return hits.sort((a, b) => a.length - b.length)[0] ?? null;
}
// Where a link to a missing page would create it.
function newPathFor(target, from) {
  const p = joinPath(target.startsWith('/') ? '' : dirOf(from || ''), target.trim());
  return MD.test(p) ? p : p + '.md';
}
function fileUrl(p) {
  const e = files.get(p);
  if (!e) return '';
  if (e.text != null) return URL.createObjectURL(new Blob([e.text], { type: 'text/markdown' }));
  return (e.url ??= URL.createObjectURL(e.file));
}

/* ---------- Routing ---------- */

// The location hash holds the page and an optional heading: #/folder/page.md#heading
function route(path, anchor) {
  return '#/' + path.split('/').map(encodeURIComponent).join('/') + (anchor ? '#' + encodeURIComponent(anchor) : '');
}
function parseHash() {
  const h = location.hash;
  if (!h.startsWith('#/')) return null;
  const rest = h.slice(2), i = rest.indexOf('#');
  return {
    path: (i < 0 ? rest : rest.slice(0, i)).split('/').map(safeDecode).join('/'),
    anchor: i < 0 ? '' : safeDecode(rest.slice(i + 1)),
  };
}
function go(path, anchor) {
  const h = route(path, anchor);
  if (location.hash === h) onHash(); else location.hash = h;
}
function defaultPage() {
  for (const c of ['README.md', 'index.md', 'Home.md', 'home.md', 'readme.md', 'Index.md']) if (files.has(c)) return c;
  return pages().sort(collator.compare)[0] ?? null;
}
function onHash() {
  if (!wiki) return;
  let r = parseHash();
  if (!r) {
    const p = defaultPage();
    if (p) { history.replaceState(null, '', route(p)); r = { path: p, anchor: '' }; }
  }
  closeDrawer();
  const changed = !r || r.path !== current;
  if (changed) {
    current = r?.path ?? null;
    if (current) for (let d = dirOf(current); d; d = dirOf(d)) openDirs.add(d);
    if (editing || layout.edopen) setEditing(files.get(current)?.text != null, true);
    render();
    renderTree();
    // On the first page of a wiki the editor was hidden (#work) when setEditing refreshed it.
    if (editing) cm.refresh();
    $('viewPane').scrollTop = 0;
  }
  if (r?.anchor) scrollToAnchor(r.anchor);
}
function scrollToAnchor(anchor) {
  const page = $('page');
  const target = page.querySelector(`[id="${CSS.escape(anchor)}"]`) || page.querySelector(`[id="${CSS.escape(slug(anchor))}"]`);
  target?.scrollIntoView({ block: 'start' });
}

/* ---------- Markdown ---------- */

// Text colours of [text]{name}: theme-aware classes .c-name (style.css).
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'];
const md = new marked.Marked({ gfm: true });
// Definition list (see the dl extension): a term line that does not start another block, then ": definition" lines.
const DL_TERM = String.raw` {0,3}(?![ :]|[-*+]\s|\d{1,9}[.)]\s|[#>|]|\`\`\`|~~~)[^\n]*\S[^\n]*\n`;
const DL_DEF = String.raw` {0,3}:[ \t][^\n]*(?:\n(?: {2,}|\t)[^\n]*\S[^\n]*)*(?:\n|$)`;
const DL_START = new RegExp(String.raw`(^|\n)${DL_TERM} {0,3}:[ \t]`);
const DL = new RegExp(String.raw`^${DL_TERM}(?:${DL_DEF})+(?:\n*${DL_TERM}(?:${DL_DEF})+)*\n*`);
md.use(markedFootnote());
md.use({
  extensions: [
    { // ![[page.md]] alone on its line: the page is included here (see docs/include-syntax.md).
      name: 'include', level: 'block',
      start(src) { const m = /(^|\n) {0,3}!\[\[/.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer(src) {
        const m = /^ {0,3}!\[\[([^[\]\n]+)\]\] *(?:\n+|$)/.exec(src);
        if (m) return { type: 'include', raw: m[0], target: m[1].trim() };
      },
      renderer: tok => `<div class="include-ph" data-target="${esc(tok.target)}"></div>\n`,
    },
    {
      name: 'mathBlock', level: 'block',
      start(src) { const m = /(^|\n) {0,3}\$\$/.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer(src) {
        const m = /^ {0,3}\$\$([\s\S]+?)\$\$ *(?:\n+|$)/.exec(src);
        if (m) return { type: 'mathBlock', raw: m[0], tex: m[1].trim() };
      },
      renderer: tok => `<div class="math-ph" data-tex="${esc(tok.tex)}"></div>\n`,
    },
    { // [[page|label]] wiki link; ![[image.png]] inside a line shows the image.
      name: 'wiki', level: 'inline',
      start(src) { const i = src.indexOf('[['); return i < 0 ? undefined : i > 0 && src[i - 1] === '!' ? i - 1 : i; },
      tokenizer(src) {
        const m = /^(!?)\[\[([^[\]\n]+)\]\]/.exec(src);
        if (!m) return;
        const bar = m[2].indexOf('|');
        return { type: 'wiki', raw: m[0], embed: !!m[1], target: (bar < 0 ? m[2] : m[2].slice(0, bar)).trim(), label: bar < 0 ? null : m[2].slice(bar + 1).trim() };
      },
      renderer(tok) {
        if (tok.embed && (IMG.test(tok.target) || DIO.test(tok.target.replace(/#.*/, '')))) {
          const width = /^\d+$/.test(tok.label ?? '') ? ` width="${tok.label}"` : '';
          return `<img data-file="${esc(tok.target)}" alt="${width ? '' : esc(tok.label ?? '')}"${width}>`;
        }
        const label = tok.label || tok.target.replace(MD, '').replace('#', ' › ');
        return `<a class="wikilink" data-wiki="${esc(tok.target)}">${esc(label)}</a>`;
      },
    },
    { // [text]{red}: coloured text, a colour of the palette (COLORS) or #rgb / #rrggbb. Text and brackets may nest.
      // [[Page]]{red} colours a wiki link.
      name: 'color', level: 'inline',
      start(src) { const i = src.indexOf('['); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^(\[\[[^[\]\n]+\]\])\{ *([a-z]+|#[0-9a-f]{3}|#[0-9a-f]{6}) *\}/i.exec(src) || /^\[((?:\\.|\[\[[^[\]\n]*\]\]|\[[^[\]\n]*\]|[^[\]\\])+)\]\{ *([a-z]+|#[0-9a-f]{3}|#[0-9a-f]{6}) *\}/i.exec(src);
        if (!m) return;
        const color = m[2].toLowerCase().replace('grey', 'gray');
        if (color[0] !== '#' && !COLORS.includes(color)) return;
        return { type: 'color', raw: m[0], color, tokens: this.lexer.inlineTokens(m[1]) };
      },
      renderer(tok) {
        const attr = tok.color[0] === '#' ? `style="color: ${tok.color}"` : `class="c-${tok.color}"`;
        return `<span ${attr}>${this.parser.parseInline(tok.tokens)}</span>`;
      },
    },
    // ==highlight==, H~2~O subscript, X^2^ superscript. ~x~ is a subscript only without unescaped spaces (as in
    // Pandoc): ~~x~~ and ~a b~ are left to marked's strikethrough. They keep their delimiter for editing in the preview.
    ...[['mark', 'mark', '==', /==(?=[^\s=])(?:\\.|[^\\\n])*?[^\s\\]==(?!=)/], ['sub', 'sub', '~', /(?<!~)~(?!~)(?:\\.|[^\s~\\])+~(?!~)/],
      ['sup', 'sup', '^', /\^(?:\\.|[^\s^\\])+\^/]].map(([name, tag, d, re, at = new RegExp('^' + re.source.replace('(?<!~)', ''))]) => ({
      name, level: 'inline',
      start(src) { const m = re.exec(src); return m ? m.index : undefined; },
      tokenizer(src) {
        const m = at.exec(src);
        if (m) return { type: name, raw: m[0], tokens: this.lexer.inlineTokens(m[0].slice(d.length, -d.length)) };
      },
      renderer(tok) { return `<${tag}${markLines ? ` data-d="${d}"` : ''}>${this.parser.parseInline(tok.tokens)}</${tag}>`; },
    })),
    { // :name: GitHub emoji shortcode (vendor/emoji.js); unknown names stay text.
      name: 'emoji', level: 'inline',
      start(src) {
        for (const m of src.matchAll(/:([a-z0-9_+-]+):/g)) if (Object.hasOwn(EMOJI, m[1])) return m.index;
      },
      tokenizer(src) {
        const m = /^:([a-z0-9_+-]+):/.exec(src);
        if (m && Object.hasOwn(EMOJI, m[1])) return { type: 'emoji', raw: m[0], name: m[1] };
      },
      renderer: tok => `<span class="emoji" title="${tok.raw}">${EMOJI[tok.name]}</span>`,
    },
    { // ## Heading {#custom-id}: the heading renderer takes the id (data-id, see render()); elsewhere the text stays.
      name: 'headingId', level: 'inline',
      start(src) { const m = / *\{#[\w:.-]+\} *$/.exec(src); return m ? m.index : undefined; },
      tokenizer(src) {
        const m = /^ *\{#([\w:.-]+)\} *$/.exec(src);
        if (m) return { type: 'headingId', raw: m[0], id: m[1] };
      },
      renderer: tok => tok.inHeading ? '' : esc(tok.raw),
    },
    { // Definition list: a term line, then one or more ": definition" lines (continued by indented lines).
      name: 'dl', level: 'block',
      start(src) { const m = DL_START.exec(src); return m ? m.index + m[1].length : undefined; },
      tokenizer(src) {
        const m = DL.exec(src);
        if (!m) return;
        const items = [];
        let def = false; // the previous line is part of a definition
        for (const line of m[0].replace(/\n+$/, '').split('\n')) {
          const d = /^ {0,3}:[ \t]+(.*)$/.exec(line), it = items.at(-1);
          if (!line.trim()) def = false;
          else if (d) { it.defs.push(d[1]); def = true; }
          else if (def && /^(?: {2,}|\t)/.test(line)) it.defs[it.defs.length - 1] += '\n' + line.trim();
          else { items.push({ term: line.trim(), defs: [] }); def = false; }
        }
        for (const it of items) { it.term = this.lexer.inlineTokens(it.term); it.defs = it.defs.map(d => this.lexer.inlineTokens(d.trim())); }
        return { type: 'dl', raw: m[0], items };
      },
      renderer(tok) {
        return `<dl>\n${tok.items.map(it => `<dt>${this.parser.parseInline(it.term)}</dt>\n${it.defs.map(d => `<dd>${this.parser.parseInline(d)}</dd>\n`).join('')}`).join('')}</dl>\n`;
      },
    },
    { // $$...$$ inside a line (display); $...$, not followed by a digit, so that prices are left alone.
      name: 'math', level: 'inline',
      start(src) { const i = src.indexOf('$'); return i < 0 ? undefined : i; },
      tokenizer(src) {
        let m = /^\$\$((?:\\[\s\S]|[^\\$])+?)\$\$/.exec(src);
        if (m) return { type: 'math', raw: m[0], tex: m[1].trim(), display: true };
        m = /^\$(?!\s)((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?!\d)/.exec(src);
        if (m) return { type: 'math', raw: m[0], tex: m[1] };
      },
      renderer: tok => `<span class="math-ph"${tok.display ? ' data-display' : ''} data-tex="${esc(tok.tex)}"></span>`,
    },
  ],
  renderer: {
    heading(tok) {
      const hid = tok.tokens.find(x => x.type === 'headingId');
      if (!hid) return false;
      hid.inHeading = true;
      return `<h${tok.depth} data-id="${esc(hid.id)}">${this.parser.parseInline(tok.tokens)}</h${tok.depth}>\n`;
    },
    code(tok) {
      if ((tok.lang || '').trim().toLowerCase() === 'mermaid') return `<pre class="mermaid-ph">${esc(tok.text)}</pre>\n`;
      return false;
    },
  },
});
// While markLines is set, an empty <i class="ln" data-line="n" data-end="e"> goes before each top-level block:
// lines [n, e) are its source. The preview uses them to follow the editor (see previewY).
// Paragraphs, headings, code blocks and tables that can be edited in the preview (see editablePreview) get data-edit
// (table cells that can be edited get data-cell); the inline
// tokens are wrapped: text in <span class="md-t">, links, images, maths... in <span class="md-atom">, with their source in data-md (URI-encoded).
let markLines = false;
// Under tok (lists, quotes), gives each task list checkbox its source line, so that it can be ticked in the preview
// (see toggleTask), and each text of a list item its source lines [li, liEnd), so that it can be typed in the preview.
function itemLines(tok, line, item = false) {
  if (tok.type === 'checkbox') { tok.line = line; return; }
  if (item && (tok.type === 'text' || tok.type === 'paragraph') && tok.tokens?.length) {
    const box = tok.tokens[0].type === 'checkbox' ? tok.tokens.shift() : null; // loose task item: the checkbox is in the paragraph
    if (box) box.line = line;
    if (tok.tokens.length && wrapInline(tok.tokens)) { tok.li = line; tok.liEnd = line + tok.raw.replace(/\n+$/, '').split('\n').length; }
    if (box) tok.tokens.unshift(box);
    return;
  }
  if (!['list', 'list_item', 'blockquote'].includes(tok.type)) return; // not the items of other lists (definition lists...)
  for (const c of tok.items || tok.tokens || []) { itemLines(c, line, tok.type === 'list_item'); line += (c.raw ?? '').split('\n').length - 1; }
}
const INLINE_ATOMS = new Set(['link', 'image', 'wiki', 'color', 'math', 'codespan', 'br', 'footnoteRef', 'emoji', 'headingId']);
const htmlTok = text => ({ type: 'html', raw: '', text, block: false, inLink: false, inRawBlock: false });
function wrapInline(tokens) {
  const out = [];
  for (const t of tokens) {
    const cls = t.type === 'text' || t.type === 'escape' ? 'md-t' : INLINE_ATOMS.has(t.type) ? 'md-atom' : '';
    if (cls) out.push(htmlTok(`<span class="${cls}" data-md="${encodeURIComponent(t.raw)}">`), t, htmlTok('</span>')); // encoded: DOMPurify trims attributes
    else if (['strong', 'em', 'del', 'mark', 'sub', 'sup'].includes(t.type) && wrapInline(t.tokens)) out.push(t);
    else return false;
  }
  tokens.splice(0, tokens.length, ...out);
  return true;
}
function itemText(r, tok) {
  const box = tok.tokens[0].type === 'checkbox' ? r.checkbox(tok.tokens[0]) : '';
  return `${box}<span class="li-t" data-edit="l" data-line="${tok.li}" data-end="${tok.liEnd}">${r.parser.parseInline(box ? tok.tokens.slice(1) : tok.tokens)}</span>`;
}
// Bold, italic and strikethrough keep their opening delimiter (** or __, * or _, ~~ or ~) for editing in the preview.
md.use({
  renderer: {
    strong(tok) { return markLines ? `<strong data-d="${esc(tok.raw.slice(0, 2))}">${this.parser.parseInline(tok.tokens)}</strong>` : false; },
    em(tok) { return markLines ? `<em data-d="${esc(tok.raw[0])}">${this.parser.parseInline(tok.tokens)}</em>` : false; },
    tablecell(tok) {
      if (!markLines) return false;
      const tag = tok.header ? 'th' : 'td';
      return `<${tag}${tok.align ? ` align="${tok.align}"` : ''}${tok.edit ? ' data-cell=""' : ''}>${this.parser.parseInline(tok.tokens)}</${tag}>\n`;
    },
    del(tok) { return markLines ? `<del data-d="${esc(/^~+/.exec(tok.raw)[0])}">${this.parser.parseInline(tok.tokens)}</del>` : false; },
    // The text of a list item edited in the preview (see itemLines), after its checkbox if any.
    text(tok) { return markLines && tok.li != null ? itemText(this, tok) : false; },
    paragraph(tok) { return markLines && tok.li != null ? `<p>${itemText(this, tok)}</p>\n` : false; },
    checkbox(tok) { return markLines && tok.line != null ? `<input${tok.checked ? ' checked=""' : ''} type="checkbox" data-task="${tok.line}"> ` : false; },
  },
  hooks: {
    processAllTokens(tokens) {
      if (!markLines) return tokens;
      const out = [];
      let line = 0;
      for (const tok of tokens) {
        if (tok.type !== 'footnotes' && tok.type !== 'space') {
          const end = line + tok.raw.replace(/\n+$/, '').split('\n').length;
          const edit = (tok.type === 'paragraph' || tok.type === 'heading') && tok.tokens?.length && wrapInline(tok.tokens) ? ` data-edit="${tok.type[0]}"`
            : tok.type === 'code' && (tok.lang || '').trim().toLowerCase() !== 'mermaid' ? ' data-edit="c"'
              : tok.type === 'table' && [tok.header, ...tok.rows].flat().map(c => (c.edit = wrapInline(c.tokens))).some(Boolean) ? ' data-edit="t"' : '';
          out.push({ type: 'html', block: true, pre: false, raw: '', text: `<i class="ln" data-line="${line}" data-end="${end}"${edit}></i>` });
        }
        out.push(tok);
        if (tok.type !== 'footnotes') { itemLines(tok, line); line += tok.raw.split('\n').length - 1; }
      }
      tokens.splice(0, tokens.length, ...out); // in place: the array also carries the link definitions
      return tokens;
    },
  },
});
hljs.configure({ ignoreUnescapedHTML: true });
// Images must not load before fixLinks has turned their relative paths into local file URLs.
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName !== 'IMG') return;
  if (node.hasAttribute('src')) { node.dataset.src = node.getAttribute('src'); node.removeAttribute('src'); }
  node.removeAttribute('srcset');
});

// One render of the page being shown: the top page and a count of rendered files (for unique ids).
let build = { top: '', count: 0 };

// Markdown text to sanitised DOM. Files may come from anywhere: no script survives.
function toBox(text, lines = false) {
  const box = document.createElement('div');
  markLines = lines;
  try { box.append(DOMPurify.sanitize(md.parse(text), { RETURN_DOM_FRAGMENT: true })); } finally { markLines = false; }
  return box;
}

// Renders one file, then its includes, recursively. stack: keys (path#section) of the files being included.
function buildFile(path, stack, section = '', label = '') {
  const n = build.count++;
  const box = toBox(files.get(path)?.text ?? '', !n);
  if (n) { // ids of included files (footnotes, raw HTML) are made unique
    const ids = new Set();
    for (const e of box.querySelectorAll('[id]')) { ids.add(e.id); e.id = `i${n}-${e.id}`; }
    for (const a of box.querySelectorAll('a[href^="#"]')) {
      const id = safeDecode(a.getAttribute('href').slice(1));
      if (ids.has(id)) a.setAttribute('href', `#i${n}-${id}`);
    }
  }
  if (section && !extractSection(box, section)) return null;
  if (label) {
    const h = [...box.children].find(isHeading);
    if (h) h.textContent = label; else box.prepend(el('h1', {}, label));
  }
  fixLinks(box, path);
  for (const ph of box.querySelectorAll('.mermaid-ph')) ph.dataset.file = path; // so that the diagram can be edited from the page
  for (const ph of box.querySelectorAll('.include-ph')) ph.replaceWith(includeNode(ph, path, stack, box));
  return box;
}

// Keeps only the heading named section and what follows it, up to the next heading of the same or a higher level.
function extractSection(box, section) {
  const want = slug(section), heads = [...box.children].filter(isHeading);
  const h = heads.find(x => x.dataset.id === section || slug(x.textContent) === want);
  if (!h) return false;
  const level = +h.tagName[1], keep = [h];
  for (let n = h.nextElementSibling; n && !(isHeading(n) && +n.tagName[1] <= level); n = n.nextElementSibling) keep.push(n);
  box.replaceChildren(...keep);
  return true;
}

function includeError(msg) { return el('div', { className: 'inc-error', role: 'note' }, msg); }

function includeNode(ph, from, stack, box) {
  const raw = ph.dataset.target, bar = raw.indexOf('|');
  const target = bar < 0 ? raw : raw.slice(0, bar).trim(), label = bar < 0 ? '' : raw.slice(bar + 1).trim();
  const hash = target.indexOf('#');
  const file = hash < 0 ? target : target.slice(0, hash).trim(), section = hash < 0 ? '' : target.slice(hash + 1).trim();
  if (DIO.test(file)) {
    const p = resolveFile(file, from);
    if (!p) return includeError(t('File not found: {path}', { path: file }));
    return drawioPh(p, section, label);
  }
  if (IMG.test(file)) {
    const p = resolveFile(file, from);
    if (!p) return includeError(t('File not found: {path}', { path: file }));
    const img = el('img', { src: fileUrl(p), alt: /^\d+$/.test(label) ? '' : label, dataset: { path: p } });
    if (/^\d+$/.test(label)) img.width = +label;
    return el('p', {}, img);
  }
  const p = file ? resolvePage(file, from) : from;
  if (!p) return includeError(t('Page not found: {path}', { path: file }));
  const key = p + '#' + slug(section);
  if (stack.includes(key)) return includeError(t('Include loop: {chain}', { chain: [...stack, key].map(k => k.replace(/#$/, '')).join(' → ') }));
  if (stack.length > MAX_DEPTH) return includeError(t('Includes nested too deeply (more than {n} levels).', { n: MAX_DEPTH }));
  const inner = buildFile(p, [...stack, key], section, label);
  if (!inner) return includeError(t('Section “{section}” not found in {path}', { section, path: p }));

  // The included headings go one level below the heading that precedes the include.
  let prev = 0;
  for (const h of box.querySelectorAll('h1, h2, h3, h4, h5, h6'))
    if (h.compareDocumentPosition(ph) & Node.DOCUMENT_POSITION_FOLLOWING && !h.closest('.footnotes')) prev = +h.tagName[1];
  const heads = [...inner.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(h => !h.closest('.footnotes'));
  if (prev && heads.length) {
    const delta = prev + 1 - Math.min(...heads.map(h => +h.tagName[1]));
    if (delta) for (const h of heads) {
      const nh = document.createElement('h' + Math.max(1, Math.min(6, +h.tagName[1] + delta)));
      for (const a of h.attributes) nh.setAttribute(a.name, a.value);
      nh.append(...h.childNodes);
      h.replaceWith(nh);
    }
  }
  const head = el('div', { className: 'inc-head' },
    el('a', { href: route(p, section ? slug(section) : '') }, p + (section ? ' › ' + section : '')),
    el('button', { type: 'button', dataset: { edit: p } }, t('Edit')));
  const sec = el('section', { className: 'include', dataset: { src: p } }, head);
  sec.append(...inner.childNodes);
  return sec;
}

// Turns the links and images of a file into wiki navigation and local file URLs.
function fixLinks(box, from) {
  for (const a of box.querySelectorAll('a')) {
    let href = a.getAttribute('href');
    if (a.dataset.wiki != null) href = a.dataset.wiki;
    else if (href == null) continue;
    else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      a.target = '_blank'; a.rel = 'noopener noreferrer';
      if (!/^mailto:/i.test(href)) a.classList.add('ext');
      continue;
    } else href = safeDecode(href);
    const hash = href.indexOf('#');
    const target = hash < 0 ? href : href.slice(0, hash), anchor = hash < 0 ? '' : href.slice(hash + 1);
    if (!target && a.dataset.wiki == null) { a.href = route(build.top, anchor); continue; }
    const wikiLink = a.dataset.wiki != null;
    if (wikiLink || MD.test(target) || !/\.[a-z0-9]{1,5}$/i.test(baseName(target))) {
      // A link without extension may name a file that is not a page (LICENSE, Makefile...).
      const p = target ? resolvePage(target, from) ?? (wikiLink ? null : resolveFile(target, from)) : from;
      if (p) { a.href = route(p, wikiLink && anchor ? slug(anchor) : anchor); a.dataset.page = p; }
      else {
        const np = newPathFor(target, from);
        a.href = route(np); a.classList.add('broken');
        a.title = t('Page not found: {path}', { path: np });
      }
    } else {
      const p = resolveFile(target, from);
      if (p) { a.href = route(p); a.dataset.page = p; }
      else { a.classList.add('broken'); a.title = t('File not found: {path}', { path: target }); a.removeAttribute('href'); }
    }
  }
  for (const img of box.querySelectorAll('img')) {
    const src = img.dataset.file ?? img.dataset.src;
    if (!src) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) { img.src = src; continue; }
    const hash = DIO.test(src.replace(/#.*/, '')) ? src.indexOf('#') : -1, file = safeDecode(hash < 0 ? src : src.slice(0, hash));
    const p = resolveFile(file, from);
    if (p && DIO.test(p)) img.replaceWith(drawioPh(p, hash < 0 ? '' : safeDecode(src.slice(hash + 1)), img.getAttribute('width') ?? img.alt));
    else if (p) { img.src = fileUrl(p); img.dataset.path = p; }
    else { img.removeAttribute('src'); img.alt ||= src; img.classList.add('broken'); }
  }
}

// After insertion: maths, code colouring, diagrams.
function enrich(root) {
  for (const e of root.querySelectorAll('.math-ph')) {
    try { katex.render(e.dataset.tex, e, { displayMode: e.tagName === 'DIV' || 'display' in e.dataset, throwOnError: false }); }
    catch (err) { e.className = 'render-error'; e.textContent = err.message; }
  }
  for (const c of root.querySelectorAll('pre > code[class*="language-"]')) {
    const lang = /language-(\S+)/.exec(c.className)?.[1];
    if (lang && hljs.getLanguage(lang)) hljs.highlightElement(c);
  }
  renderMermaid(root).catch(fail);
  renderDrawio(root).catch(fail);
  for (const img of root.querySelectorAll('img[data-path]')) {
    if (img.closest('a')) continue; // an image link: a button inside would follow it
    const fig = el('span', { className: 'fig' });
    img.replaceWith(fig);
    fig.append(img, figTools(img.dataset.path));
  }
}
// Buttons shown over an image or a diagram of the wiki: rename it (links updated), and edit it for a draw.io diagram.
function figTools(path) {
  const tools = el('span', { className: 'fig-tools' });
  const button = (icon, label, onclick) => {
    const b = el('button', { type: 'button', className: 'icon', title: label, 'aria-label': label, onclick });
    b.innerHTML = `<svg class="i" aria-hidden="true"><use href="#${icon}"/></svg>`;
    tools.append(b);
  };
  if (DIO.test(path)) button('i-edit', t('Edit diagram'), async () => { if (wiki.kind !== 'fs' || await writable()) openDrawio(path); });
  button('i-rename', t('Rename or move'), () => askRenameFile(path));
  return tools;
}

// draw.io: a placeholder in the page, then the viewer draws the file. page: name or number (from 1) of the diagram page;
// label: a number is a width in pixels.
function drawioPh(path, page = '', label = '') {
  return el('div', { className: 'drawio-ph', dataset: { path, page, width: /^\d+$/.test(label) ? label : '' } });
}
// A link of a diagram: web addresses in a new tab, relative ones ('wiki:' prefix, see renderDrawio) like Markdown links.
function drawioLink(href, from) {
  if (/^(https?|mailto):/i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
  if (!href.startsWith('wiki:')) return;
  const a = el('a', { href: href.slice(5) });
  fixLinks(el('div', {}, a), from);
  if (a.dataset.page || a.hash && !a.target) location.hash = a.hash;
  else if (a.target) a.click(); // a file of the wiki
  else status(a.title, true); // not found
}
const drawioText = new WeakMap(); // File -> promise of its text, read once
async function renderDrawio(root) {
  const phs = root.querySelectorAll('.drawio-ph');
  if (!phs.length) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  for (const ph of phs) {
    const { path, page, width } = ph.dataset, file = files.get(path)?.file;
    const out = el('div', { className: 'drawio' });
    let xml = null, index = 0;
    try {
      if (!window.GraphViewer) throw new Error(t('The draw.io viewer is missing.'));
      if (!file) throw new Error(t('File not found: {path}', { path }));
      if (!drawioText.has(file)) drawioText.set(file, file.text());
      xml = mxUtils.parseXml(await drawioText.get(file)).documentElement;
      if (!/^(mxfile|mxGraphModel)$/.test(xml?.nodeName)) throw new Error(t('Not a draw.io diagram: {path}', { path }));
      if (page) {
        const names = [...xml.getElementsByTagName('diagram')].map(d => d.getAttribute('name') ?? '');
        index = /^\d+$/.test(page) ? +page - 1 : names.findIndex(n => slug(n) === slug(page));
        if (!names[index]) throw new Error(t('Page “{name}” not found in {path}', { name: page, path }));
      }
    } catch (err) {
      out.className = 'render-error';
      out.textContent = t('Diagram error: {message}', { message: err.message || String(err) });
      xml = null;
    }
    if (!ph.isConnected) return; // the page was rendered again meanwhile
    ph.replaceWith(out);
    if (!xml) continue;
    const box = out.appendChild(el('div', { className: 'dio-box' })); // the drawing, centred; out spans the width, its edit button at the right
    if (width) box.style.width = width + 'px';
    try {
      const viewer = new GraphViewer(box, xml, { page: index, nav: true, resize: true, center: true, lightbox: false, target: '_blank',
        highlight: '#0b6470', 'dark-mode': dark ? 'dark' : 'light',
        'auto-fit': !!width, border: 8 });
      viewer.graph.domainUrl = viewer.graph.domainPathUrl = 'wiki:'; // relative links stay recognisable
      viewer.graph.openLink = href => drawioLink(href, path); // the viewer would leave the wiki
      out.append(figTools(path));
    } catch (err) {
      out.className = 'render-error';
      out.textContent = t('Diagram error: {message}', { message: err.message || String(err) });
    }
  }
}

let mermaidTheme = '', mermaidN = 0;
const mermaidCache = new Map(); // theme + source -> svg, so that the preview does not flicker while typing
// Renders a diagram to SVG markup, cached; throws on a syntax error.
async function mermaidSvg(src) {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
  if (mermaidTheme !== theme) { mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme }); mermaidTheme = theme; }
  const key = theme + '\n' + src;
  let svg = mermaidCache.get(key);
  if (svg) return svg;
  const id = 'mmd' + ++mermaidN;
  try { svg = (await mermaid.render(id, src)).svg; }
  finally { document.getElementById('d' + id)?.remove(); }
  mermaidCache.set(key, svg);
  if (mermaidCache.size > 100) mermaidCache.delete(mermaidCache.keys().next().value);
  return svg;
}
async function renderMermaid(root) {
  const blocks = root.querySelectorAll('pre.mermaid-ph');
  if (!blocks.length || !window.mermaid) return;
  const seen = new Map(); // file + source -> how many identical diagrams came before
  for (const pre of blocks) {
    const src = pre.textContent, file = pre.dataset.file, out = el('div', { className: 'mermaid' });
    try { out.innerHTML = await mermaidSvg(src); }
    catch (err) {
      out.className = 'render-error';
      out.textContent = t('Diagram error: {message}', { message: err.message || String(err) });
    }
    if (!pre.isConnected) return; // the page was rendered again meanwhile
    if (file && files.get(file)?.text != null) {
      const k = file + '\n' + src, nth = seen.get(k) || 0;
      seen.set(k, nth + 1);
      const b = el('button', { type: 'button', className: 'icon mmd-edit', title: t('Edit diagram'), 'aria-label': t('Edit diagram'),
        onclick: () => editDiagramIn(file, src, nth) });
      b.innerHTML = '<svg class="i" aria-hidden="true"><use href="#i-edit"/></svg>';
      out.append(b);
    }
    pre.replaceWith(out);
  }
}

/* ---------- Page view ---------- */

function render() {
  const page = $('page');
  const has = !!wiki;
  $('welcome').hidden = has;
  $('pagebar').hidden = $('work').hidden = !has;
  document.body.classList.toggle('open', has);
  if (!has) return;
  markBroken();
  const entry = current && files.get(current);
  for (const b of ['edit', 'rename', 'download', 'delete']) $(b).disabled = !entry;
  renderCrumbs();
  if (!current) {
    page.replaceChildren(el('h1', {}, wiki.name), el('p', { className: 'hint' }, t('There is no Markdown page here yet.')),
      el('button', { className: 'primary', onclick: () => createPage('index.md') }, t('Create the first page')));
    document.title = wiki.name;
    finishPage();
    return;
  }
  if (!entry || entry.text == null) {
    if (entry) renderFile(page, current, entry);
    else page.replaceChildren(el('h1', {}, pageName(current)), el('p', { className: 'hint' }, t('This page does not exist yet.')),
      el('button', { className: 'primary', onclick: () => createPage(current) }, t('Create this page')));
    setTitle();
    finishPage();
    return;
  }
  if (pvEdit) { commitPreview(); pvEdit = null; }
  pvDirty = false;
  build = { top: current, count: 0 };
  const box = buildFile(current, [current + '#']);
  const seen = new Map();
  for (const h of box.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (h.closest('.footnotes')) continue;
    let id = h.dataset.id || slug(h.textContent) || 'section';
    const k = seen.get(id) || 0;
    seen.set(id, k + 1);
    if (k) id += '-' + k;
    h.id = id;
  }
  page.replaceChildren(...box.childNodes);
  editablePreview();
  enrich(page);
  setTitle();
  finishPage();
  placeCursorMark();
}
// A file of the wiki that is not a Markdown page: an image or a diagram is shown, a text file (no NUL byte, valid UTF-8)
// as code; any other file can be opened as text on demand (asText).
const asText = new Set();
const fileText = new WeakMap(); // File -> promise of { text, binary }, read once
function readText(file) {
  if (!fileText.has(file)) fileText.set(file, file.slice(0, 8192).arrayBuffer().then(async head => {
    const b = new Uint8Array(head);
    let binary = b.includes(0);
    if (!binary) try { new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: true }); } catch { binary = true; }
    return { text: await file.text(), binary };
  }));
  return fileText.get(file);
}
function renderFile(page, path, entry) {
  const visual = IMG.test(path) || DIO.test(path), forced = asText.has(path);
  const toggle = el('button', { type: 'button', onclick: () => { forced ? asText.delete(path) : asText.add(path); render(); } },
    forced ? t('Show the file') : t('Open as text'));
  const bar = el('p', { className: 'file-bar' }, el('a', { href: fileUrl(path), download: baseName(path) }, t('Download this file')), ' ', toggle);
  page.replaceChildren(el('h1', {}, baseName(path)), bar);
  if (visual && !forced) {
    if (DIO.test(path)) { bar.before(drawioPh(path)); enrich(page); }
    else bar.before(el('p', {}, el('img', { src: fileUrl(path), alt: baseName(path) })));
    return;
  }
  const hint = el('p', { className: 'hint' }, t('Loading…'));
  page.append(hint);
  readText(entry.file).then(({ text, binary }) => {
    if (current !== path || !hint.isConnected) return;
    if (binary && !forced) { hint.textContent = t('This file is not a Markdown page.'); return; }
    toggle.hidden = !visual && !binary;
    const code = el('code', {}, text);
    const lang = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
    if (lang && hljs.getLanguage(lang) && text.length < 500000) { code.className = 'language-' + lang; hljs.highlightElement(code); }
    hint.replaceWith(el('pre', { className: 'file-text' }, code));
  }, fail);
}
// Title of the browser tab: the page's title, or its file name with the .md extension if the setting asks for it.
function setTitle() {
  if (!wiki || !current) return;
  const e = files.get(current);
  document.title = (e?.text != null ? (document.body.classList.contains('ext') ? baseName(current) : titleOf(current)) : e ? baseName(current) : shownName(current)) + ' – ' + wiki.name;
}
function finishPage() {
  renderHeads();
  renderBacklinks();
}

function renderCrumbs() {
  const ol = $('crumbs');
  ol.replaceChildren();
  if (!current) return;
  const parts = current.split('/');
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    const index = last ? null : resolvePage(parts.slice(0, i + 1).join('/') + '/', '');
    ol.append(el('li', {}, index && index.startsWith(parts.slice(0, i + 1).join('/') + '/')
      ? el('a', { href: route(index) }, part) : last ? shownName(current) + (isDirty(files.get(current) ?? {}) ? ' ●' : '') : part));
  });
}

// Title of a page: its first level-1 heading, otherwise its file name.
const titles = new Map();
function titleOf(p) {
  const text = files.get(p)?.text ?? '';
  const c = titles.get(p);
  if (c?.text === text) return c.title;
  const m = /^ {0,3}# +(.+?) *#* *$/m.exec(text.replace(/^(```|~~~)[\s\S]*?^\1/gm, ''));
  const title = m ? m[1].replace(/ *\{#[\w:.-]+\}$/, '').replace(/[*_`[\]]/g, '') : pageName(p);
  titles.set(p, { text, title });
  return title;
}

// The headings of the current page, under its entry in the page list.
let sideHeads = [];
function renderHeads() {
  const heads = [...$('page').querySelectorAll('h1, h2, h3, h4')].filter(h => h.id && !h.closest('.footnotes'));
  if (heads[0]?.tagName === 'H1' && heads.filter(h => h.tagName === 'H1').length === 1) heads.shift();
  const min = Math.min(...heads.map(h => +h.tagName[1]));
  sideHeads = heads.map(h => ({ id: h.id, level: +h.tagName[1] - min + 2, text: h.textContent }));
  renderSideHeads();
}
function renderSideHeads() {
  document.querySelector('#tree ul.heads')?.remove();
  const a = document.querySelector('#tree a[aria-current=page]');
  if (a && sideHeads.length) a.closest('li').append(el('ul', { className: 'heads', ariaLabel: t('On this page') },
    ...sideHeads.map(h => el('li', { className: 'l' + h.level }, el('a', { href: route(current, h.id), dataset: { id: h.id }, onclick: () => cursorToHead(h.id) }, h.text)))));
  markHeads();
}
// Source line of a heading of the preview: the line of the include for a heading of an included page.
function headLine(id) {
  for (let e = document.getElementById(id); e && e.id !== 'page'; e = e.parentElement) {
    const m = e.previousElementSibling;
    if (m?.classList.contains('ln')) return Math.min(+m.dataset.line, cm.lineCount() - 1);
  }
  return -1;
}
// In the editor, a click on a heading of the page list puts the cursor on its source line.
function cursorToHead(id) {
  if (!editing) return;
  const line = headLine(id);
  if (line < 0) return;
  cm.setCursor(line, 0);
  cm.scrollTo(null, cm.heightAtLine(line, 'local'));
}
// Highlights the section being read: in the editor, the one of the cursor line; otherwise the one at the top of the preview.
function markHeads() {
  let active = '';
  if (editing && !document.body.classList.contains('preview')) {
    const cur = cm.getCursor('head').line;
    let last = -1;
    for (const { id } of sideHeads) {
      const l = headLine(id);
      if (l < 0 || l > cur) continue;
      if (l !== last) active = id; // the headings of one include share its line: the first one is kept
      last = l;
    }
  } else {
    const top = $('viewPane').getBoundingClientRect().top;
    for (const { id } of sideHeads) {
      const h = document.getElementById(id);
      if (h && h.getBoundingClientRect().top - top < 40) active = id;
    }
  }
  for (const a of document.querySelectorAll('#tree .heads a')) a.classList.toggle('active', a.dataset.id === active);
}
$('viewPane').addEventListener('scroll', () => requestAnimationFrame(markHeads), { passive: true });

/* ---------- Backlinks ---------- */

const linkCache = new Map(); // path -> { text, links: Set of page paths }
let linkFiles = -1; // the page list the cache was computed for
function linksOf(p) {
  const text = files.get(p)?.text ?? '';
  const c = linkCache.get(p);
  if (c?.text === text) return c.links;
  const links = new Set();
  const src = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
  for (const m of src.matchAll(/!?\[\[([^[\]\n|#]*)[^\]\n]*\]\]/g)) {
    const r = m[1].trim() ? resolvePage(m[1], p) : null;
    if (r && r !== p) links.add(r);
  }
  for (const m of src.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:|^#/i.test(m[1])) continue;
    const f = safeDecode(m[1].split('#')[0]);
    if (f && (MD.test(f) || !/\.[a-z0-9]{1,5}$/i.test(baseName(f)))) {
      const r = resolvePage(f, p);
      if (r && r !== p) links.add(r);
    }
  }
  linkCache.set(p, { text, links });
  return links;
}
// Pages that link to the page or file p.
function linkingTo(p) {
  if (files.get(p)?.text != null) return pages().filter(x => x !== p && linksOf(x).has(p));
  return pages().filter(x => fileRefs(x).some(r => resolveFile(r.file, x) === p));
}
function renderBacklinks() {
  const box = $('backlinks'), ul = box.querySelector('ul');
  const all = pages();
  if (linkFiles !== all.length) { linkCache.clear(); linkFiles = all.length; } // resolution changes when pages come and go
  const from = !current || !files.has(current) ? [] : linkingTo(current);
  ul.replaceChildren(...from.sort(collator.compare).map(p => el('li', {}, el('a', { href: route(p) }, titleOf(p)),
    el('span', { className: 'hint' }, '  ' + p))));
  box.hidden = !from.length;
}

/* ---------- Sidebar ---------- */

const openDirs = new Set();
const ICON = (id, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
// The rename button shown on the hover of a folder or page of the list.
function treeAct(label, dataset) {
  const b = el('button', { type: 'button', className: 'icon tree-act', title: label, 'aria-label': label, dataset });
  b.innerHTML = ICON('i-rename');
  return b;
}
function renderTree() {
  const q = $('filter').value.trim().toLowerCase();
  const root = { dirs: new Map(), pages: [] };
  for (const p of files.keys()) { // pages and other files (images, diagrams...), to rename, move or delete them
    if (q && !p.toLowerCase().includes(q)) continue;
    let node = root;
    for (const d of p.split('/').slice(0, -1)) {
      if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), pages: [] });
      node = node.dirs.get(d);
    }
    node.pages.push(p);
  }
  const first = p => /^(readme|index|home)\.md$/i.test(baseName(p)) ? 0 : MD.test(p) ? 1 : 2;
  const list = (node, prefix) => {
    const ul = el('ul', { role: prefix ? 'group' : 'tree' });
    for (const [name, sub] of [...node.dirs].sort((a, b) => collator.compare(a[0], b[0]))) {
      const path = prefix ? prefix + '/' + name : name, open = !!q || openDirs.has(path);
      const btn = el('button', { type: 'button', className: 'dir', ariaExpanded: String(open), dataset: { dir: path } }, name);
      btn.insertAdjacentHTML('afterbegin', `${ICON('i-chev', 'chev')}${ICON('i-folder')}`);
      const li = el('li', { role: 'treeitem' }, el('div', { className: 'tree-row' }, btn,
        treeAct(t('Rename or move the folder'), { moveDir: path })));
      if (open) li.append(list(sub, path));
      ul.append(li);
    }
    for (const p of node.pages.sort((a, b) => first(a) - first(b) || collator.compare(a, b))) {
      const md = MD.test(p), a = el('a', { href: route(p), dataset: { path: p }, title: p }, shownName(p));
      a.insertAdjacentHTML('afterbegin', ICON(md ? 'i-page' : IMG.test(p) || DIO.test(p) ? 'i-image' : 'i-file'));
      if (!md) a.classList.add('file');
      if (p === current) a.setAttribute('aria-current', 'page');
      if (isDirty(files.get(p))) a.classList.add('dirty');
      ul.append(el('li', { role: 'treeitem' }, el('div', { className: 'tree-row' }, a, treeAct(t('Rename or move'), { renamePage: p }))));
    }
    return ul;
  };
  const ul = list(root, '');
  ul.id = 'tree';
  ul.setAttribute('aria-label', t('Pages'));
  const old = $('tree'), top = old.scrollTop; // #tree is the scroll container: keep its position
  old.replaceWith(ul);
  ul.scrollTop = top;
  renderSideHeads();
}
function closeDrawer() {
  document.body.classList.remove('drawer');
  if (matchMedia('(max-width: 900px)').matches) $('menu').setAttribute('aria-expanded', 'false');
}
$('side').addEventListener('click', e => {
  if (e.target.closest('#tree a')) closeDrawer();
  const m = e.target.closest('button[data-move-dir]');
  if (m) { askMoveDir(m.dataset.moveDir); return; }
  const r = e.target.closest('button[data-rename-page]');
  if (r) { editTreeName(r.dataset.renamePage); return; }
  const b = e.target.closest('button.dir');
  if (!b) return;
  const d = b.dataset.dir;
  openDirs.has(d) ? openDirs.delete(d) : openDirs.add(d);
  renderTree();
  document.querySelector(`#tree button[data-dir="${CSS.escape(d)}"]`)?.focus();
});
$('filter').addEventListener('input', renderTree);
$('side').addEventListener('keydown', e => {
  const a = e.key === 'F2' && e.target.closest?.('#tree a[data-path]');
  if (a) { e.preventDefault(); editTreeName(a.dataset.path); }
});
// Renaming a page or a file in the list: its name is typed in place of its entry (a / moves it, relative to its folder).
function editTreeName(p) {
  const a = document.querySelector(`#tree a[data-path="${CSS.escape(p)}"]`);
  if (!a || !wiki) return;
  const md = MD.test(p);
  const input = el('input', { type: 'text', className: 'tree-edit', value: shownName(p), spellcheck: false,
    'aria-label': md ? t('New name or location of the page:') : t('New name or location of the file:') });
  let done = false;
  const end = ok => {
    if (done) return;
    done = true;
    const v = input.value.trim().replace(/\\/g, '/');
    let np = v && joinPath(dirOf(p), v);
    if (!ok || !np || np === p) { renderTree(); focusTree(p); return; }
    if (!md) { tryRenameFile(p, np).then(() => { if (files.has(p)) renderTree(); focusTree(files.has(p) ? p : withExt(p, np)); }); return; }
    if (!MD.test(np)) np += '.md';
    if (np === p) { renderTree(); focusTree(p); return; }
    renamePage(p, np).then(() => focusTree(files.has(np) ? np : p), fail);
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); end(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); }
  });
  input.addEventListener('blur', () => end(true));
  a.closest('.tree-row').replaceChildren(input);
  input.focus();
  input.select();
}
const focusTree = p => document.querySelector(`#tree a[data-path="${CSS.escape(p)}"]`)?.focus();

/* ---------- Search ---------- */

let found = [], foundSel = 0;
function search(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const p of pages()) {
    const text = files.get(p).text ?? '', hay = text.toLowerCase(), name = p.toLowerCase(), title = titleOf(p).toLowerCase();
    if (!words.every(w => hay.includes(w) || name.includes(w))) continue;
    let score = 0, at = -1;
    for (const w of words) {
      if (title.includes(w)) score += 20;
      if (name.includes(w)) score += 10;
      const i = hay.indexOf(w);
      if (i >= 0) { score += 1 + Math.min(5, hay.split(w).length - 2); if (at < 0) at = i; }
    }
    out.push({ p, score, snippet: at < 0 ? '' : text.slice(Math.max(0, at - 40), at + 90).replace(/\s+/g, ' ') });
  }
  return out.sort((a, b) => b.score - a.score || collator.compare(a.p, b.p)).slice(0, 40);
}
function highlight(text, words) {
  const frag = document.createDocumentFragment();
  if (!words.length) { frag.append(text); return frag; }
  const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let last = 0;
  for (const m of text.matchAll(re)) {
    frag.append(text.slice(last, m.index), el('mark', {}, m[0]));
    last = m.index + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}
function showResults() {
  const q = $('search').value, ul = $('results');
  found = search(q);
  foundSel = 0;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  ul.replaceChildren(...found.map((r, i) => el('li', { role: 'option', ariaSelected: String(i === foundSel), dataset: { i } },
    el('b', {}, highlight(titleOf(r.p), words)), el('small', {}, r.p), r.snippet ? el('small', {}, highlight(r.snippet, words)) : '')));
  if (q.trim() && !found.length) ul.append(el('li', { className: 'hint' }, t('No page found.')));
  ul.hidden = !q.trim();
}
function pickResult(i) {
  const r = found[i];
  if (!r) return;
  $('results').hidden = true;
  $('search').value = '';
  $('search').blur();
  go(r.p);
}
$('search').addEventListener('input', showResults);
$('search').addEventListener('focus', () => { if ($('search').value.trim()) showResults(); });
$('search').addEventListener('keydown', e => {
  const items = $('results').querySelectorAll('li[role=option]');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!items.length) return;
    foundSel = (foundSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.setAttribute('aria-selected', String(i === foundSel)));
    items[foundSel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') { e.preventDefault(); pickResult(foundSel); }
  else if (e.key === 'Escape') { $('results').hidden = true; $('search').blur(); }
});
$('results').addEventListener('mousedown', e => {
  const li = e.target.closest('li[data-i]');
  if (li) { e.preventDefault(); pickResult(+li.dataset.i); }
});
$('search').addEventListener('blur', () => setTimeout(() => { $('results').hidden = true; }, 100));

/* ---------- Editor ---------- */

// CodeMirror 5 with the key bindings and mouse gestures of VS Code. Each page keeps its own document, so its own undo history.
const Pos = CodeMirror.Pos, MAC = CodeMirror.keyMap.default === CodeMirror.keyMap.macDefault;
const MD_MODE = { name: 'markdown', highlightFormatting: true, strikethrough: true, taskLists: true, fencedCodeBlockHighlighting: false };
const docs = new Map(); // path -> CodeMirror.Doc

// Alt+Click adds a cursor, Shift+Alt+drag selects a column, Shift+Click extends.
function mouseConfig(cm, repeat, e) {
  return {
    unit: e.altKey && e.shiftKey ? 'rectangle' : repeat === 'double' ? 'word' : repeat === 'triple' ? 'line' : 'char',
    addNew: e.altKey && !e.shiftKey,
    extend: e.shiftKey && !e.altKey,
  };
}
// Shift+Alt+Up/Down: copies the lines of each selection above or below it; the selection follows the copy.
CodeMirror.commands.copyLinesUp = cm => copyLines(cm, true);
CodeMirror.commands.copyLinesDown = cm => copyLines(cm, false);
function copyLines(cm, up) {
  const sels = cm.listSelections(), blocks = [];
  for (const r of sels) {
    const a = r.from(), b = r.to(), to = b.line > a.line && b.ch === 0 ? b.line - 1 : b.line, last = blocks.at(-1);
    if (last && a.line <= last.to) last.to = Math.max(last.to, to); else blocks.push({ from: a.line, to });
  }
  let added = 0;
  for (const bl of blocks) { bl.added = added; added += bl.to - bl.from + 1; }
  cm.operation(() => {
    for (const bl of [...blocks].reverse()) cm.replaceRange(cm.getRange(Pos(bl.from, 0), Pos(bl.to)) + '\n', Pos(bl.from, 0), null, '*copy');
    cm.setSelections(sels.map(r => {
      const bl = blocks.find(x => r.from().line >= x.from && r.from().line <= x.to);
      const d = bl.added + (up ? 0 : bl.to - bl.from + 1);
      return { anchor: Pos(r.anchor.line + d, r.anchor.ch), head: Pos(r.head.line + d, r.head.ch) };
    }));
  });
}
// Shift+Alt+I: a cursor at the end of every selected line.
CodeMirror.commands.cursorsAtLineEnds = cm => {
  const out = [];
  for (const r of cm.listSelections()) {
    const a = r.from(), b = r.to();
    for (let l = a.line; l <= b.line; l++)
      if (l === a.line || l < b.line || b.ch > 0) out.push({ anchor: Pos(l, cm.getLine(l).length), head: Pos(l, cm.getLine(l).length) });
  }
  cm.setSelections(out);
};
// Tab indents the lines of a selection that spans lines, otherwise inserts spaces at every cursor.
CodeMirror.commands.tabIndent = cm => {
  if (cm.listSelections().some(r => r.anchor.line !== r.head.line)) cm.execCommand('indentMore');
  else cm.replaceSelection(' '.repeat(cm.getOption('indentUnit')), 'end', '+input');
};
CodeMirror.commands.mdBold = () => wrap('**');
CodeMirror.commands.mdItalic = () => wrap('*');
CodeMirror.commands.quickOpen = () => { $('search').focus(); $('search').select(); };

// VS Code (Windows / Linux) bindings; on a Mac, Ctrl becomes Cmd.
const VSCODE_KEYS = {
  'Tab': 'tabIndent', 'Shift-Tab': 'indentLess', 'Ctrl-]': 'indentMore', 'Ctrl-[': 'indentLess',
  'Enter': 'newlineAndIndentContinueMarkdownList',
  'Alt-Up': 'swapLineUp', 'Alt-Down': 'swapLineDown', 'Shift-Alt-Up': 'copyLinesUp', 'Shift-Alt-Down': 'copyLinesDown',
  'Ctrl-Alt-Up': 'addCursorToPrevLine', 'Ctrl-Alt-Down': 'addCursorToNextLine', 'Shift-Alt-I': 'cursorsAtLineEnds',
  'Ctrl-D': 'selectNextOccurrence', 'Ctrl-K Ctrl-D': 'skipAndSelectNextOccurrence',
  'Shift-Ctrl-L': 'findAllUnder', 'Ctrl-F2': 'findAllUnder', 'Ctrl-L': 'selectLine',
  'Ctrl-U': 'undoSelection', 'Shift-Ctrl-U': 'redoSelection', 'Esc': 'singleSelectionTop',
  'Shift-Ctrl-K': 'deleteLine', 'Ctrl-Enter': 'insertLineAfter', 'Shift-Ctrl-Enter': 'insertLineBefore',
  'Ctrl-/': 'toggleCommentIndented', 'Shift-Alt-A': 'toggleCommentIndented',
  'Shift-Ctrl-\\': 'goToBracket', 'Ctrl-Up': 'scrollLineUp', 'Ctrl-Down': 'scrollLineDown',
  'Shift-Ctrl-[': 'fold', 'Shift-Ctrl-]': 'unfold', 'Ctrl-K Ctrl-0': 'foldAll', 'Ctrl-K Ctrl-J': 'unfoldAll',
  'Ctrl-K Ctrl-U': 'upcaseAtCursor', 'Ctrl-K Ctrl-L': 'downcaseAtCursor',
  'Ctrl-F': 'findPersistent', 'F3': 'findPersistentNext', 'Shift-F3': 'findPersistentPrev', 'Ctrl-H': 'replace',
  'Ctrl-G': 'jumpToLine', 'Ctrl-B': 'mdBold', 'Ctrl-I': 'mdItalic', 'Ctrl-P': 'quickOpen',
};
CodeMirror.keyMap.vscode = { fallthrough: 'default' };
for (const [k, cmd] of Object.entries(VSCODE_KEYS)) {
  let key = MAC ? k.replace(/Ctrl-/g, 'Cmd-') : k;
  if (MAC && k === 'Ctrl-G') key = 'Ctrl-G';
  if (MAC && k === 'Ctrl-H') key = 'Cmd-Alt-F';
  CodeMirror.keyMap.vscode[key] = cmd;
}
CodeMirror.normalizeKeyMap(CodeMirror.keyMap.vscode);

const CM_PHRASES = ['Search:', '(Use /re/ syntax for regexp search)', 'Replace:', 'Replace all:', 'Replace with:', 'With:',
  'Replace?', 'Yes', 'No', 'All', 'Stop', 'Jump to line:', '(Use line:column or scroll% syntax)'];
const cm = CodeMirror($('source'), {
  value: '', mode: MD_MODE, keyMap: 'vscode', configureMouse: mouseConfig,
  lineNumbers: true, lineWrapping: true, indentUnit: 2, tabSize: 4, indentWithTabs: false,
  styleActiveLine: { nonEmpty: true }, matchBrackets: true, autoCloseBrackets: '()[]{}""``',
  highlightSelectionMatches: { showToken: /[\p{L}\p{N}_]/u, minChars: 2, delay: 150 },
  foldGutter: true, gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter'],
  spellcheck: false, screenReaderLabel: 'Markdown source', inputStyle: 'textarea',
});
// Two or more spaces at the end of a non-blank line (a Markdown hard line break): shown as dots (.cm-hard-break).
cm.addOverlay({
  token(stream) {
    if (stream.sol() && /^ *$/.test(stream.string)) { stream.skipToEnd(); return null; }
    if (stream.match(/^ {2,}$/)) return 'hard-break';
    if (!stream.match(/^[^ ]+/)) stream.match(/^ +/);
    return null;
  },
});
function translateEditor() {
  const phrases = Object.fromEntries(CM_PHRASES.map(p => [p, t(p)]));
  cm.setOption('phrases', phrases);
  mcm.setOption('phrases', phrases);
  mcm.getInputField().setAttribute('aria-label', t('Mermaid source'));
}

// The selection of the editor (the main one), in the shape of a textarea's: offsets into value.
function edGet() {
  const d = cm.getDoc();
  return { selectionStart: d.indexFromPos(d.getCursor('from')), selectionEnd: d.indexFromPos(d.getCursor('to')), value: d.getValue() };
}
function edSelect(s, e = s) { cm.setSelection(cm.posFromIndex(s), cm.posFromIndex(e)); }
function resetEditor() { docs.clear(); cm.swapDoc(CodeMirror.Doc('', MD_MODE)); }

let previewTimer = 0;
function setEditing(on, quiet = false) {
  editing = on && files.get(current)?.text != null;
  document.body.classList.toggle('editing', editing);
  document.body.classList.remove('preview');
  $('tabWrite').setAttribute('aria-selected', 'true');
  $('tabPreview').setAttribute('aria-selected', 'false');
  $('edit').querySelector('use').setAttribute('href', editing ? '#i-eye' : '#i-edit');
  $('edit').lastChild.textContent = editing ? t('View') : t('Edit');
  if (!editing && pvEdit) { commitPreview(); pvEdit = null; if (pvDirty) render(); }
  editablePreview();
  if (editing) {
    const text = files.get(current).text;
    let d = docs.get(current);
    if (!d) { d = CodeMirror.Doc(text, MD_MODE); d.path = current; docs.set(current, d); }
    else if (d.getValue() !== text) d.setValue(text);
    if (cm.getDoc() !== d) cm.swapDoc(d);
    cm.refresh();
    markBroken();
    if (!quiet) cm.focus();
  }
  markHeads();
  placeCursorMark();
}
$('edit').onclick = () => setEditing(!editing);
$('tabWrite').onclick = $('tabPreview').onclick = e => {
  const preview = e.currentTarget.id === 'tabPreview';
  document.body.classList.toggle('preview', preview);
  $('tabWrite').setAttribute('aria-selected', String(!preview));
  $('tabPreview').setAttribute('aria-selected', String(preview));
  if (!preview) { cm.refresh(); cm.focus(); }
  markHeads();
  placeCursorMark();
};

function changed(p) {
  const a = document.querySelector(`#tree a[data-path="${CSS.escape(p)}"]`);
  a?.classList.toggle('dirty', isDirty(files.get(p) ?? {}));
  updateBar();
  keepSoon();
}
cm.on('changes', () => {
  const e = files.get(cm.getDoc().path), v = cm.getValue();
  if (!e || e.text === v) return;
  e.text = v;
  changed(e.path);
  clearTimeout(previewTimer);
  if (pvEdit) return; // rendered when the focus leaves the preview
  previewTimer = setTimeout(() => {
    const pane = $('viewPane'), top = pane.scrollTop;
    render();
    pane.scrollTop = top;
    followCursor();
  }, 250);
});

/* ---------- Editor: link completion ---------- */

// Completes the target of [[...]], ![[...]], [..](...) and ![..](...) with the pages and files of the wiki.
// The target is the relative path of the file, as is.
function linkContext(cm) {
  const c = cm.getCursor(), before = cm.getLine(c.line).slice(0, c.ch);
  let m = /(!?)\[\[([^[\]|#\n]*)$/.exec(before);
  if (m) return { wiki: true, embed: !!m[1], typed: m[2], from: Pos(c.line, c.ch - m[2].length) };
  m = /(!?)\[(?:\\.|[^\]\n])*\]\(\s*(<?)([^()\s<>#]*)$/.exec(before);
  if (m) return { wiki: false, embed: !!m[1], angle: !!m[2], typed: m[3], from: Pos(c.line, c.ch - m[3].length) };
  return null;
}
function linkHint(cm) {
  const ctx = linkContext(cm), page = cm.getDoc().path;
  if (!ctx || !page) return;
  const typed = loose(safeDecode(ctx.typed)).replace(/^[./-]+/, '');
  const cands = [...files.keys()].filter(p => p !== page && (ctx.embed
    ? IMG.test(p) || DIO.test(p) || (ctx.wiki && MD.test(p)) : ctx.wiki ? MD.test(p) : true));
  const list = [];
  for (const p of cands) {
    const key = loose(p), at = key.indexOf(typed);
    if (typed && at < 0) continue;
    let text = relPath(dirOf(page), p);
    if (!ctx.wiki && !ctx.angle) text = text.replace(/[ ()<>%]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
    const rank = (baseName(key).startsWith(typed) ? 0 : loose(baseName(p)).includes(typed) ? 1 : 2) * 1e4 + at;
    list.push({ text, displayText: p, rank, hint: pickLink(ctx) });
  }
  if (!list.length) return;
  list.sort((a, b) => a.rank - b.rank || collator.compare(a.displayText, b.displayText));
  return { list: list.slice(0, 50), from: ctx.from, to: cm.getCursor() };
}
// Puts the target in, then the closing ]] or ) unless it follows already, and moves the cursor past it.
const pickLink = ctx => (cm, data, item) => {
  const close = ctx.wiki ? ']]' : (ctx.angle ? '>' : '') + ')';
  const end = data.to, rest = cm.getLine(end.line).slice(end.ch);
  const skip = rest.startsWith(close) ? close.length : 0;
  cm.replaceRange(item.text + (skip ? '' : close), data.from, end, 'complete');
  const at = cm.getCursor();
  cm.setCursor(Pos(at.line, at.ch + skip));
};
const HINT_OPTIONS = { hint: linkHint, completeSingle: false, closeCharacters: /[()[\]{}|#<>\n]/ };
// Typing opens the list; closebrackets types its pairs with no origin.
const typedChange = c => c.origin === '+input' || (c.origin == null && c.text.length === 1 && /^[[\]()]+$/.test(c.text[0]));
cm.on('changes', (_, list) => {
  if (list.some(typedChange) && !cm.state.completionActive && cm.somethingSelected() === false && linkContext(cm)) cm.showHint(HINT_OPTIONS);
});
CodeMirror.commands.linkHint = cm => cm.showHint(HINT_OPTIONS);
cm.addKeyMap({ 'Ctrl-Space': 'linkHint' });

/* ---------- Editor: broken links ---------- */

// Links and images of the edited page that point to no page or file: underlined in red (.cm-broken-link).
function markBroken() {
  if (!editing) return;
  const d = cm.getDoc(), p = d.path;
  if (!p || files.get(p)?.text !== d.getValue()) return;
  cm.operation(() => {
    for (const m of d.getAllMarks()) if (m.className === 'cm-broken-link') m.clear();
    for (const { start, end, file, encoded } of fileRefs(p)) {
      const f = file.trim(), page = !encoded || MD.test(f) || !/\.[a-z0-9]{1,5}$/i.test(baseName(f));
      if (resolveFile(f, p) || (page && resolvePage(f, p))) continue;
      const title = page ? t('Page not found: {path}', { path: newPathFor(f, p) }) : t('File not found: {path}', { path: f });
      d.markText(d.posFromIndex(start), d.posFromIndex(end), { className: 'cm-broken-link', attributes: { title } });
    }
  });
}

/* ---------- Editor: preview position ---------- */

// The top page is rendered with an empty <i class="ln" data-line="n"> before each of its blocks (see markLines).
// previewY gives the position in the preview of a source line, between the blocks around it.
// If at is given, at.block is set to the block shown for that line (null at the end of a container),
// at.first tells whether y is the top of that block, and at.start is the first source line of the block.
function previewY(line, at) {
  const pane = $('viewPane'), page = $('page'), base = pane.getBoundingClientRect().top - pane.scrollTop;
  const marks = page.querySelectorAll('.ln'); // in document order, also inside raw HTML blocks (<center>...)
  if (!marks.length) return null;
  const end = () => page.getBoundingClientRect().bottom - base;
  // Top of the first shown block after the mark. Hidden blocks (closed <details>...) are skipped,
  // and a mark with nothing shown after it in its container takes the bottom of the container.
  const shown = n => n.checkVisibility ? n.checkVisibility({ contentVisibilityAuto: false }) : n.getClientRects().length > 0;
  const y = m => {
    for (let e = m; e.parentElement && e !== page; e = e.parentElement) {
      let n = e.nextElementSibling;
      while (n && (n.classList.contains('ln') || !shown(n))) n = n.nextElementSibling;
      if (n) { if (at) at.block = n; return n.getBoundingClientRect().top - base; }
      if (e.parentElement !== page && shown(e.parentElement)) return e.parentElement.getBoundingClientRect().bottom - base;
    }
    return end();
  };
  let i = -1;
  for (let k = 0; k < marks.length && +marks[k].dataset.line <= line; k++) i = k;
  if (i < 0) return 0;
  if (at) at.block = null;
  const l1 = +marks[i].dataset.line, y1 = y(marks[i]), block = at?.block;
  const next = marks[i + 1], l2 = next ? +next.dataset.line : cm.lineCount(), y2 = next ? y(next) : end();
  if (at) { at.block = block; at.first = line <= l1; at.start = l1; }
  return y1 + (y2 - y1) * Math.min(1, (line - l1) / Math.max(1, l2 - l1));
}
let followed = 0; // when followCursor last scrolled the preview
let lastSync = null; // followCursor or syncScroll: done again when the preview changes size
let holdFollow = 0; // until when followCursor leaves the preview where it is (after a checkbox is ticked in it)
// Scrolls the preview to y. Over the last half screen of the editor, y is drawn toward the end of the preview,
// so that both ends are shown together (the preview and the editor seldom have the same space below their last block).
function scrollPreview(y) {
  const pane = $('viewPane'), s = cm.getScrollInfo(), range = s.height - s.clientHeight, max = pane.scrollHeight - pane.clientHeight;
  if (range > 0) y += (max - y) * Math.max(0, 1 - (range - s.top) / Math.min(s.clientHeight / 2, range));
  pane.scrollTop = y;
}
// Scrolls the preview so that the line of the cursor is level with the cursor (on each move of the cursor and each input).
function followCursor() {
  if (!editing || pvEdit || layout.nofollow || Date.now() < holdFollow || document.body.classList.contains('preview')) return;
  const head = cm.getCursor('head');
  const y = previewY(head.line);
  if (y == null) return;
  const pane = $('viewPane');
  scrollPreview(y - (cm.cursorCoords(head, 'window').top - pane.getBoundingClientRect().top));
  followed = Date.now();
  lastSync = followCursor;
}
// A small mark in the left margin of the preview shows where the line of the cursor is.
// Its height is one line of the block there (a heading's is taller than a paragraph's).
function lineHeight(el) {
  const s = getComputedStyle(el), lh = parseFloat(s.lineHeight);
  return Number.isNaN(lh) ? parseFloat(s.fontSize) * 1.2 : lh; // line-height: normal
}
function placeCursorMark() {
  const mark = $('cursorMark'), at = {}, head = cm.getCursor('head');
  const y = editing && !document.body.classList.contains('preview') ? previewY(head.line, at) : null;
  mark.hidden = y == null;
  const cell = y != null && at.block?.tagName === 'TABLE' ? cursorCell(at.block, head.line - at.start, cm.getLine(head.line), head.ch) : null;
  const old = $('page').querySelector('.cur-cell');
  if (old !== cell) { old?.classList.remove('cur-cell'); cell?.classList.add('cur-cell'); }
  if (y == null) return;
  const inc = at.block?.matches('section.include') ? at.block : null;
  if (cell || inc) { // the mark takes the height of the row, or of the whole included page
    const r = (cell?.parentElement ?? inc).getBoundingClientRect(), pane = $('viewPane');
    mark.style.top = r.top - pane.getBoundingClientRect().top + pane.scrollTop + 'px';
    mark.style.height = r.height + 'px';
    return;
  }
  // Down to the first line of text of the block (lists, quotes, tables, code blocks...), past their padding.
  let b = at.block, pad = 0;
  while (b?.firstElementChild && !b.matches('.drawio, .mermaid') && !b.firstChild.nodeValue?.trim() && !getComputedStyle(b.firstElementChild).display.startsWith('inline')
    && /^(UL|OL|DL|LI|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|DETAILS|DIV|CENTER|FIGURE)$/.test(b.tagName)) {
    pad += parseFloat(getComputedStyle(b).paddingTop) || 0;
    b = b.firstElementChild;
  }
  if (b) pad += parseFloat(getComputedStyle(b).paddingTop) || 0;
  let h = lineHeight(b ?? $('page'));
  // An image, a diagram or display maths on the first line makes it taller: the mark takes its height.
  if (b && at.first) {
    const top = b.getBoundingClientRect().top + (parseFloat(getComputedStyle(b).paddingTop) || 0);
    const media = b.matches('.drawio, .mermaid') ? [b.querySelector(':scope > .dio-box') ?? b]
      : b.querySelectorAll(':is(img, svg:not(.i):not(svg svg), canvas, video, iframe, object, .katex-display):not(:is(.drawio, .mermaid) *), .drawio > .dio-box, .mermaid');
    for (const m of media) {
      const r = m.getBoundingClientRect();
      if (r.top - top >= h) break; // on a later line
      h = Math.max(h, r.bottom - top);
    }
  }
  mark.style.top = y + (at.first ? pad : 0) + 'px';
  mark.style.height = h + 'px';
}
// On the next frame: when the cursor was out of view, the editor has scrolled to it by then.
let followFrame = 0;
cm.on('cursorActivity', () => {
  markHeads();
  cancelAnimationFrame(followFrame);
  followFrame = requestAnimationFrame(() => { followCursor(); placeCursorMark(); });
});
// Scrolling the editor scrolls the preview to the same place (unless the scroll comes from moving the cursor).
function syncScroll() {
  if (!editing || pvEdit) return;
  const top = cm.getScrollInfo().top, l = cm.lineAtHeight(top, 'local');
  const h0 = cm.heightAtLine(l, 'local'), h1 = l + 1 < cm.lineCount() ? cm.heightAtLine(l + 1, 'local') : h0 + 1;
  const y = previewY(l + Math.max(0, Math.min(1, (top - h0) / Math.max(1, h1 - h0))));
  if (y == null) return;
  const pane = $('viewPane');
  scrollPreview(y - (cm.getScrollerElement().getBoundingClientRect().top - pane.getBoundingClientRect().top));
  lastSync = syncScroll;
}
cm.on('scroll', () => { if (Date.now() - followed >= 200) syncScroll(); });
// Images, diagrams and maths are laid out after the render: the preview is synced again when its height changes.
let resyncFrame = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(resyncFrame);
  resyncFrame = requestAnimationFrame(() => { lastSync?.(); placeCursorMark(); });
}).observe($('page'));

/* ---------- Editor: editable preview ---------- */

// While editing, paragraphs, headings and code blocks of the top page can be typed in the preview (blocks marked data-edit, see markLines).
// Each change is written back to the source lines of the block; the preview is rendered again when the focus leaves it.
const PLAIN_ONLY = (() => { try { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only'; } catch { return false; } })();
const pvText = new WeakMap(); // .md-t span -> its text as rendered
// Plain-text editing keeps line breaks (Chromium forces white-space: pre-wrap), so the soft breaks of a .md-t span are
// shown as spaces; pvSrc keeps its text with them, to put them back in the source (see withBreaks).
const pvSrc = new WeakMap();
let pvTimer = 0, pvDirty = false;
function editableBlock(mark) {
  const b = mark.nextElementSibling;
  const kind = mark.dataset.edit;
  return b && !b.classList.contains('ln') && (kind === 'p' ? b.tagName === 'P' : kind === 'c' ? b.tagName === 'PRE' && b.firstElementChild?.tagName === 'CODE'
    : kind === 't' ? b.tagName === 'TABLE' : isHeading(b)) ? b : null;
}
function editablePreview() {
  const blocks = [];
  for (const mark of $('page').querySelectorAll('.ln[data-edit]')) {
    const block = editableBlock(mark);
    if (block) blocks.push(...mark.dataset.edit === 't' ? block.querySelectorAll('th[data-cell], td[data-cell]') : [block]);
  }
  blocks.push(...$('page').querySelectorAll('.li-t')); // texts of list items: their own mark
  for (const b of blocks) {
    if (!editing) { b.classList.remove('pv-edit'); for (const e of [b, ...b.querySelectorAll('.md-atom')]) e.removeAttribute('contenteditable'); continue; }
    b.classList.add('pv-edit');
    b.contentEditable = PLAIN_ONLY ? 'plaintext-only' : 'true';
    b.spellcheck = b.tagName !== 'PRE';
    for (const a of b.querySelectorAll('.md-atom')) a.contentEditable = 'false';
    for (const t of b.querySelectorAll('.md-t')) {
      if (!pvSrc.has(t)) { pvSrc.set(t, t.textContent); t.textContent = t.textContent.replace(/\n/g, ' '); }
      pvText.set(t, t.textContent);
    }
  }
}
// Escapes the Markdown characters of text typed in the preview.
function escapeMd(s) {
  const word = c => /[\p{L}\p{N}]/u.test(c || '');
  return s.replace(/\u00a0/g, ' ').replace(/[\\`*[\]$~^=_<&]/g, (c, i) =>
    c === '=' ? (s[i - 1] === '=' || s[i + 1] === '=' ? '\\' + c : c)
      : c === '_' ? (word(s[i - 1]) && word(s[i + 1]) ? c : '\\' + c)
        : c === '<' ? (/[a-z/!?]/i.test(s[i + 1] || '') ? '\\' + c : c)
          : c === '&' ? (/^&#?\w+;/.test(s.slice(i)) ? '&amp;' : c) : '\\' + c);
}
// The text cur typed over src (a .md-t span, see pvSrc), with the soft breaks of src back in the parts left unchanged.
function withBreaks(src, cur) {
  if (!src?.includes('\n')) return cur;
  const same = (s, c) => s === c || s === '\n' && (c === ' ' || c === '\u00a0');
  let a = 0, z = 0;
  while (a < src.length && a < cur.length && same(src[a], cur[a])) a++;
  while (z < src.length - a && z < cur.length - a && same(src[src.length - 1 - z], cur[cur.length - 1 - z])) z++;
  const out = cur.split(''); // UTF-16 units, as the indices above
  for (let i = 0; i < a; i++) if (src[i] === '\n') out[i] = '\n';
  for (let i = 1; i <= z; i++) if (src[src.length - i] === '\n') out[cur.length - i] = '\n';
  return out.join('');
}
// Markdown of the inline content of a block edited in the preview.
// In a table cell (cell set), every | is escaped: marked has already unescaped those of the source.
function inlineMd(node, cell = false) {
  const p = cell ? s => s.replace(/\|/g, '\\|') : s => s;
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) out += p(escapeMd(n.data));
    else if (n.nodeType !== 1 || n.tagName === 'BR') continue;
    else if (n.classList.contains('md-atom')) out += p(decodeURIComponent(n.dataset.md));
    else if (n.classList.contains('md-t')) out += p(pvText.get(n) === n.textContent ? decodeURIComponent(n.dataset.md) : escapeMd(withBreaks(pvSrc.get(n), n.textContent)));
    else if (n.dataset.d) { const inner = inlineMd(n, cell); if (inner) out += n.dataset.d + inner + n.dataset.d; }
    else out += inlineMd(n, cell);
  }
  return out;
}
// The cells of a table row: cell k is between the offsets bounds[k] and bounds[k + 1] (the | not escaped, as marked splits them).
function cellBounds(line) {
  const pipes = [];
  for (let i = 0; i < line.length; i++) if (line[i] === '\\') i++; else if (line[i] === '|') pipes.push(i);
  const lead = /^\s*\|/.test(line), trail = pipes.length > +lead && pipes.at(-1) === line.trimEnd().length - 1;
  return { trail, bounds: [lead ? pipes[0] : -1, ...pipes.slice(+lead, trail ? -1 : pipes.length), trail ? pipes.at(-1) : line.length] };
}
// The cell of the preview's table for the source row (0: header, 1: delimiter row, then the body rows) at offset ch of its line.
function cursorCell(table, row, line, ch) {
  const tr = row === 0 ? table.tHead?.rows[0] : row >= 2 ? table.tBodies[0]?.rows[row - 2] : null;
  if (!tr) return null;
  const { bounds } = cellBounds(line);
  let col = 0;
  while (col < bounds.length - 2 && ch > bounds[col + 1]) col++;
  return tr.cells[Math.min(col, tr.cells.length - 1)] ?? null;
}
// A table row with the content of cell col replaced by md.
function cellLine(line, col, md) {
  const { trail, bounds } = cellBounds(line);
  if (col >= bounds.length - 1) { // the row has fewer cells than the header
    if (!md) return line;
    let l = line.trimEnd() + (trail ? '' : ' |');
    for (let k = bounds.length - 1; k < col; k++) l += '  |';
    return l + ' ' + md + ' |';
  }
  const a = bounds[col] + 1, b = bounds[col + 1], seg = line.slice(a, b), blank = !seg.trim();
  const before = blank ? ' ' : /^\s*/.exec(seg)[0], after = blank ? ' ' : /\s*$/.exec(seg)[0];
  return line.slice(0, a) + (md ? before + md + after : blank ? seg : ' ') + line.slice(b);
}
// Block markers at the start of a line would change the kind of block: they are escaped.
const escapeStart = s => s.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2').replace(/^(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|=+\s*$)/, '\\$1');
// What goes before the text of a list item on its first line: quote and list markers, checkbox (or only the indentation on a following paragraph).
const LI_RE = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\](?=[ \t]))?(?:[ \t]+|$))?/;
// The source lines of a block: what goes before and after its inline content.
function blockFrame(mark, start, end) {
  const first = cm.getLine(start);
  if (mark.dataset.edit === 'c') {
    const open = /^( {0,3})(`{3,}|~{3,})/.exec(first);
    if (!open) return { code: 'indented' };
    const last = end - 1 > start ? cm.getLine(end - 1) : '';
    const closed = new RegExp(`^ {0,3}${open[2][0]}{${open[2].length},}[ \\t]*$`).test(last);
    return { code: 'fenced', indent: open[1], fence: open[2], pre: first, post: closed ? last : null };
  }
  if (mark.dataset.edit === 'p') return { pre: /^ */.exec(first)[0], post: '' };
  if (mark.dataset.edit === 'l') return { pre: LI_RE.exec(first)[0], post: '' };
  const atx = /^ {0,3}#{1,6}(?=[ \t]|$)[ \t]*/.exec(first);
  if (!atx) return { pre: /^ */.exec(first)[0], post: '\n' + cm.getLine(end - 1) }; // setext: underline kept
  const rest = first.slice(atx[0].length), close = /(^|[ \t]+)#+[ \t]*$|[ \t]*$/.exec(rest);
  return { pre: atx[0], post: close[0] };
}
// Source lines of a code block edited in the preview. The fence is made longer when the code holds one like it.
function codeMd(s) {
  const lines = s.el.textContent.replace(/\n$/, '').split('\n');
  if (s.code === 'indented') return lines.map(l => l && '    ' + l).join('\n');
  let { pre, post } = s;
  const c = s.fence[0], fences = lines.map(l => new RegExp(`^ {0,3}(\\${c}{3,})`).exec(l)?.[1].length || 0);
  const longest = Math.max(0, ...fences);
  if (longest >= s.fence.length) {
    const f = c.repeat(longest + 1);
    pre = pre.replace(s.fence, f);
    post = post?.replace(/[`~]+/, f) ?? null;
  }
  const code = lines.length === 1 && !lines[0] ? [] : lines.map(l => l && s.indent + l); // marked drops the indentation of the fence
  return [pre, ...code, ...(post == null ? [] : [post])].join('\n');
}
function commitPreview() {
  clearTimeout(pvTimer);
  const s = pvEdit;
  if (!s || cm.getDoc() !== s.doc || s.end > cm.lineCount()) return;
  const from = { line: s.start, ch: 0 }, to = { line: s.end - 1, ch: cm.getLine(s.end - 1).length };
  const old = cm.getRange(from, to), ol = old.split('\n');
  const nl = (s.code ? codeMd(s) : s.cell != null ? cellLine(old, s.cell, inlineMd(s.el, true)) : s.pre + escapeStart(inlineMd(s.el)) + s.post).split('\n');
  // marked drops the indentation of the following lines: it is put back while the lines stay the same
  // (with the quote markers, in a list item)
  if (!s.code && s.cell == null && nl.length === ol.length) for (let i = 1; i < nl.length; i++) nl[i] = /^(?:[ \t]*>)*[ \t]*/.exec(ol[i])[0] + nl[i].replace(/^[ \t]+/, '');
  const text = nl.join('\n');
  if (old === text) return;
  let a = 0, b = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  const base = cm.indexFromPos(from), ins = text.slice(a, text.length - b);
  cm.operation(() => {
    cm.replaceRange(ins, cm.posFromIndex(base + a), cm.posFromIndex(base + old.length - b), '+preview');
    cm.setCursor(cm.posFromIndex(base + a + ins.length));
  });
  // The markers of the blocks below follow the new line count, so that they stay right until the next render.
  const end = s.start + text.split('\n').length, d = end - s.end;
  s.end = end;
  if (s.cell == null) s.mark.dataset.end = end;
  if (d) for (const m of $('page').querySelectorAll('.ln, .li-t')) {
    if (!(s.mark.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    m.dataset.line = +m.dataset.line + d;
    m.dataset.end = +m.dataset.end + d;
  }
  pvDirty = true;
}
const pvBlock = n => n?.closest?.('#page .pv-edit[contenteditable]:not([contenteditable=false])');
$('page').addEventListener('focusin', e => {
  const el = pvBlock(e.target);
  if (!el || !editing || el === pvEdit?.el) return;
  const cell = el.matches('th, td'), mark = el.classList.contains('li-t') ? el : (cell ? el.closest('table') : el).previousElementSibling;
  let start = +mark.dataset.line, end = +mark.dataset.end;
  if (cell) { // the header row, the delimiter row, then the body rows
    const tr = el.parentElement;
    start += tr.parentElement.tagName === 'THEAD' ? 0 : tr.sectionRowIndex + 2;
    if (start >= end) return;
    end = start + 1;
  }
  if (end > cm.lineCount()) return;
  if (mark.dataset.edit === 'l' && !cm.getLine(start).slice(LI_RE.exec(cm.getLine(start))[0].length).trim()) return; // text not on the marker line
  pvEdit = { el, mark, doc: cm.getDoc(), start, end, ...(cell ? { cell: el.cellIndex } : blockFrame(mark, start, end)) };
  cm.setCursor({ line: start, ch: 0 });
});
$('page').addEventListener('focusout', e => {
  if (!pvEdit || pvEdit.el !== e.target) return;
  commitPreview();
  pvEdit = null;
  if (pvBlock(e.relatedTarget) || !pvDirty) return; // focus to another block: render later
  pvDirty = false;
  const pane = $('viewPane'), top = pane.scrollTop;
  render();
  pane.scrollTop = top;
});
$('page').addEventListener('input', e => {
  if (pvEdit?.el !== e.target) return;
  clearTimeout(pvTimer);
  pvTimer = setTimeout(commitPreview, 300);
});
$('page').addEventListener('beforeinput', e => {
  if (!pvBlock(e.target)) return;
  if (/^(format|insertFromDrop|insertLink)/.test(e.inputType) || (pvEdit?.code ? /^insertParagraph/ : /^(insertParagraph|insertLineBreak)/).test(e.inputType)) e.preventDefault();
});
$('page').addEventListener('keydown', e => {
  if (!pvBlock(e.target)) return;
  if (e.key === 'Enter') { e.preventDefault(); if (pvEdit?.code) document.execCommand('insertText', false, '\n'); }
  else if (e.key === 'Tab' && pvEdit?.code && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '    '); }
  else if (e.key === 'Escape') { e.preventDefault(); e.target.blur(); }
  else if ((e.ctrlKey || e.metaKey) && /^[biu]$/i.test(e.key)) e.preventDefault();
});
$('page').addEventListener('paste', e => {
  if (!pvBlock(e.target)) return;
  e.preventDefault();
  const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
  document.execCommand('insertText', false, pvEdit?.code ? text : text.replace(/\s*\n+\s*/g, ' '));
});
$('page').addEventListener('drop', e => { if (pvBlock(e.target)) e.preventDefault(); });

// Ticking a task list checkbox of the top page (see taskLines) writes [x] or [ ] into its source line.
const TASK_RE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)[ xX]\]/;
function toggleTask(box) {
  const e = files.get(current), line = +box.dataset.task, lines = e?.text.split('\n');
  const m = lines && TASK_RE.exec(lines[line] ?? '');
  if (!m) { box.checked = !box.checked; return; }
  const ch = m[1].length, mark = box.checked ? 'x' : ' ', d = docs.get(current);
  holdFollow = Date.now() + 1000; // the preview, rendered again, stays where it is
  lastSync = null;
  if (d && d.getValue() === e.text) d.replaceRange(mark, { line, ch }, { line, ch: ch + 1 }, '*task'); // undoable in the editor
  lines[line] = lines[line].slice(0, ch) + mark + lines[line].slice(ch + 1);
  const text = lines.join('\n');
  if (e.text === text) return; // already written by the editor (see cm.on('changes'))
  e.text = text;
  if (d && d.getValue() !== text) d.setValue(text);
  changed(current);
}
$('page').addEventListener('change', e => { if (e.target.matches?.('input[data-task]')) toggleTask(e.target); });

// Replaces [start, end) with text as one undo step, then selects [selStart, selEnd).
function replaceRange(start, end, text, selStart, selEnd) {
  cm.focus();
  cm.operation(() => {
    cm.replaceRange(text, cm.posFromIndex(start), cm.posFromIndex(end), '*md');
    const a = selStart ?? start + text.length;
    edSelect(a, selEnd ?? a);
  });
}
// Wraps every selection in mark, or unwraps them when they all are wrapped (marks inside or around the selection).
// For '*' and '**', the run of asterisks is read as bold and/or italic: '***x***' is both.
function wrap(mark) {
  const n = mark.length, c = mark[0];
  const has = k => c === '*' ? (n === 1 ? k % 2 === 1 : k >= 2) : k >= n;
  const run = (s, rev) => { let k = 0; while (k < s.length && s[rev ? s.length - 1 - k : k] === c) k++; return k; };
  const sels = cm.listSelections().map(r => {
    const from = cm.indexFromPos(r.from()), to = cm.indexFromPos(r.to()), s = cm.getRange(r.from(), r.to());
    const inner = Math.min(run(s), run(s, true), Math.floor(s.length / 2));
    const outer = Math.min(run(cm.getLine(r.from().line).slice(0, r.from().ch), true), run(cm.getLine(r.to().line).slice(r.to().ch)));
    return { from, to, s, around: has(outer), inside: has(inner) };
  }).sort((a, b) => a.from - b.from);
  const off = sels.every(r => r.around || r.inside);
  cm.focus();
  cm.operation(() => {
    let d = 0;
    const ranges = sels.map(({ from, to, s, around }) => {
      let a = from + d, b = to + d, text = s;
      if (!off) text = mark + s + mark;
      else if (around) { a -= n; b += n; }
      else text = s.slice(n, -n);
      cm.replaceRange(text, cm.posFromIndex(a), cm.posFromIndex(b), '*md');
      d += text.length - (b - a);
      const start = off ? a : a + n, len = off && !around ? text.length : s.length;
      return { anchor: cm.posFromIndex(start), head: cm.posFromIndex(start + len) };
    });
    cm.setSelections(ranges);
  });
}

/* ---------- Editor toolbar ---------- */

// Inserts text as a block of its own, with blank lines around; [selStart, selEnd) is relative to text.
function insertBlock(text, selStart = text.length, selEnd = selStart) {
  const { selectionStart: s, selectionEnd: e, value: v } = edGet();
  const before = v.slice(0, s), after = v.slice(e);
  const pre = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const post = !after ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  replaceRange(s, e, pre + text + post, s + pre.length + selStart, s + pre.length + selEnd);
}
// Replaces the lines touched by the selection with map(lines); a caret keeps its distance to the end of its line.
function setLines(map) {
  const { selectionStart: s, selectionEnd: e, value: v } = edGet();
  const end = e > s && v[e - 1] === '\n' ? e - 1 : e;
  const ls = v.lastIndexOf('\n', s - 1) + 1, n = v.indexOf('\n', end), le = n < 0 ? v.length : n;
  const next = map(v.slice(ls, le).split('\n')).join('\n');
  if (s === e) replaceRange(ls, le, next, Math.max(ls, ls + next.length - (le - s)));
  else replaceRange(ls, le, next, ls, ls + next.length);
}
const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+\[[ xX]\])?\s+/;
const LINE_MARKS = {
  ul: { re: LIST_RE, is: m => /[-*+]/.test(m[2]) && !m[3], mark: () => '- ' },
  task: { re: LIST_RE, is: m => !!m[3], mark: () => '- [ ] ' },
  ol: { re: LIST_RE, is: m => /\d/.test(m[2]), mark: i => i + 1 + '. ' },
  quote: { re: /^()(>)() ?/, is: () => true, mark: () => '> ' },
};
// Adds a line marker (list, quote) to the selected lines, or removes it when they all have it.
function toggleLines(kind) {
  const { re, is, mark } = LINE_MARKS[kind];
  setLines(lines => {
    const used = lines.filter(l => l.trim());
    const off = used.length > 0 && used.every(l => { const m = re.exec(l); return m && is(m); });
    let i = 0;
    return lines.map(l => {
      if (!l.trim() && lines.length > 1) return l;
      const m = re.exec(l), lead = m ? m[1] : /^\s*/.exec(l)[0], rest = l.slice(m ? m[0].length : lead.length);
      return off ? lead + rest : lead + mark(i++) + rest;
    });
  });
}
// No heading, then #, ##, ###, then no heading again.
function cycleHeading() {
  setLines(([line, ...more]) => {
    const m = /^(#{1,6}) +/.exec(line), n = m ? m[1].length : 0;
    return [(n >= 3 ? '' : '#'.repeat(n + 1) + ' ') + line.slice(m ? m[0].length : 0), ...more];
  });
}
function insertLink() {
  const { selectionStart: s, selectionEnd: e, value: v } = edGet(), sel = v.slice(s, e);
  if (/^(https?:\/\/|mailto:)\S+$/.test(sel)) { replaceRange(s, e, `[](${sel})`, s + 1); return; }
  const text = sel || t('Link'), out = `[${text}](https://)`;
  replaceRange(s, e, out, s + text.length + 3, s + out.length - 1);
}
function insertWikiLink() {
  const { selectionStart: s, selectionEnd: e, value: v } = edGet(), sel = v.slice(s, e);
  replaceRange(s, e, `[[${sel}]]`, s + 2, s + 2 + sel.length);
}
function insertCode() {
  const { selectionStart: s, selectionEnd: e, value: v } = edGet(), sel = v.slice(s, e);
  if (sel.includes('\n')) insertBlock('```\n' + sel.replace(/\n$/, '') + '\n```', 3);
  else wrap('`');
}
function insertTable() {
  const c = t('Column'), head = `${c} 1`;
  insertBlock(`| ${head} | ${c} 2 |\n| --- | --- |\n|  |  |`, 2, 2 + head.length);
}

// Imported files go beside the page: images (draw.io diagrams too) in images/, other files in files/.
const safeName = n => n.normalize('NFC').replace(/[\s#%?()[\]<>\\/:*"|]+/g, '-').replace(/-+(\.[^.]*)$/, '$1').replace(/^-+|-+$/g, '') || 'file';
function freePath(p) {
  if (!files.has(p)) return p;
  const dot = p.lastIndexOf('.'), stem = dot > p.lastIndexOf('/') ? p.slice(0, dot) : p, ext = p.slice(stem.length);
  for (let i = 2; ; i++) if (!files.has(`${stem}-${i}${ext}`)) return `${stem}-${i}${ext}`;
}
// Adds files ({ file, name }) to the wiki and inserts links to them at the caret.
async function addFiles(list) {
  if (!wiki || !editing || !list.length) return;
  if (wiki.kind === 'fs' && !await writable()) return;
  const dir = dirOf(current), links = [];
  for (const { file, name } of list) {
    const img = IMG.test(name) || DIO.test(name);
    const p = freePath(joinPath(dir, (img ? 'images/' : 'files/') + safeName(name)));
    await putFile(p, file);
    const rel = dir ? p.slice(dir.length + 1) : p;
    links.push(DIO.test(p) ? `![[${rel}]]` : img ? `![${baseName(p).replace(/\.[^.]*$/, '')}](${rel})` : `[${baseName(p)}](${rel})`);
  }
  keepSoon();
  renderTree();
  if (links.some(l => l.startsWith('![['))) insertBlock(links.join('\n\n')); // a diagram on its own line, as a block
  else { const { selectionStart: s, selectionEnd: e } = edGet(); replaceRange(s, e, links.join('\n')); }
  status(t('Files added: {n}', { n: links.length }));
}
// Writes a file that is not a page (an added file, a diagram) into the wiki: at once into the folder with write access.
async function putFile(p, blob) {
  let e;
  if (wiki.kind === 'fs') {
    const h = await (await dirHandle(dirOf(p))).getFileHandle(baseName(p), { create: true });
    const w = await h.createWritable();
    await w.write(blob);
    await w.close();
    e = await entryFrom(p, await h.getFile(), h);
  } else e = await entryFrom(p, blob instanceof File ? blob : new File([blob], baseName(p), { type: blob.type, lastModified: Date.now() }));
  const old = files.get(p);
  if (old?.url) URL.revokeObjectURL(old.url);
  files.set(p, e);
  touch();
  return e;
}
function pickFiles(accept) {
  $('fileInput').accept = accept;
  $('fileInput').click();
}
$('fileInput').onchange = () => {
  const list = [...$('fileInput').files].map(file => ({ file, name: file.name }));
  $('fileInput').value = '';
  addFiles(list).catch(fail);
};
// Pasted images (screenshots) are named after the time; text on the clipboard wins over files.
// Files dropped on the editor go to the drop listener of the document, instead of being inserted as text.
cm.on('drop', (_, e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
cm.on('paste', (_, e) => {
  const list = [...e.clipboardData.files];
  if (!list.length || e.clipboardData.types.includes('text/plain')) return;
  e.preventDefault();
  const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
  addFiles(list.map((file, i) => ({
    file,
    name: file.name && !/^image\.\w+$/i.test(file.name) ? file.name
      : `pasted-${stamp}${i ? '-' + i : ''}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, '')}`,
  }))).catch(fail);
});

// Colours the selection as [text]{color}; an empty color removes the colour of [text]{...} around or in the selection.
function colorText(color) {
  let { selectionStart: s, selectionEnd: e, value: v } = edGet();
  const around = v.slice(0, s).endsWith('[') && /^\]\{[^}\n]*\}/.exec(v.slice(e));
  if (around) { s--; e += around[0].length; }
  let inner = v.slice(s, e);
  const m = !around && /^\[([\s\S]*)\]\{[^}\n]*\}$/.exec(inner);
  if (m) inner = m[1];
  else if (around) inner = inner.slice(1, -around[0].length);
  if (!color) { if (around || m) replaceRange(s, e, inner, s, s + inner.length); else cm.focus(); return; }
  replaceRange(s, e, `[${inner}]{${color}}`, s + 1, s + 1 + inner.length);
}

const TOOLS = {
  bold: () => wrap('**'), italic: () => wrap('*'), heading: cycleHeading, link: insertLink, wiki: insertWikiLink,
  ul: () => toggleLines('ul'), ol: () => toggleLines('ol'), task: () => toggleLines('task'), quote: () => toggleLines('quote'),
  code: insertCode, table: insertTable, diagram: openDiagram, image: () => pickFiles('image/*'), file: () => pickFiles(''),
  drawio: () => drawioTool().catch(fail),
};
$('edTools').addEventListener('click', e => {
  const b = e.target.closest('button[data-md]');
  if (b && editing) TOOLS[b.dataset.md]();
});

// Colour menu, under its button in the toolbar: a popover, or a toggled panel where popovers are not supported.
function placeColorMenu() {
  const r = $('colorBtn').getBoundingClientRect(), s = $('colorMenu').style;
  s.top = r.bottom + 4 + 'px'; s.left = Math.max(8, Math.min(r.left, innerWidth - 220)) + 'px';
}
function closeColorMenu() { $('colorMenu').hidePopover?.(); $('colorMenu').classList.remove('open'); }
if ('popover' in HTMLElement.prototype) {
  $('colorMenu').addEventListener('beforetoggle', e => { if (e.newState === 'open') placeColorMenu(); });
} else {
  $('colorMenu').removeAttribute('popover');
  $('colorBtn').onclick = e => { e.stopPropagation(); placeColorMenu(); $('colorMenu').classList.toggle('open'); };
  document.addEventListener('click', e => { if (!$('colorMenu').contains(e.target)) $('colorMenu').classList.remove('open'); });
}
$('colorMenu').addEventListener('click', e => {
  const b = e.target.closest('button[data-color]');
  if (!b) return;
  closeColorMenu();
  if (editing) colorText(b.dataset.color);
});
$('colorPick').addEventListener('change', () => { closeColorMenu(); if (editing) colorText($('colorPick').value); });

/* ---------- draw.io editor ---------- */

// draw.io itself, in a frame, in embed mode with the JSON protocol (https://www.drawio.com/doc/faq/embed-mode).
// The address can be changed in the settings, for instance to a draw.io served on the local network.
const DRAWIO_URL = 'https://embed.diagrams.net/';
let drawioUrl = DRAWIO_URL;
try { drawioUrl = localStorage.getItem('html_md.drawio') || DRAWIO_URL; } catch { /* storage blocked */ }
$('drawioUrl').placeholder = DRAWIO_URL;
$('drawioUrl').value = drawioUrl === DRAWIO_URL ? '' : drawioUrl;
$('drawioUrl').onchange = () => {
  const v = $('drawioUrl').value.trim();
  if (v && !/^https?:\/\/[^/]/i.test(v)) { status(t('Invalid address: {url}', { url: v }), true); return; }
  drawioUrl = v || DRAWIO_URL;
  try { if (v) localStorage.setItem('html_md.drawio', v); else localStorage.removeItem('html_md.drawio'); } catch { /* not remembered */ }
};

let dio = null; // the diagram being edited: { path, frame, ready, insert: { doc, sel } when its link is still to be inserted }

// Toolbar button: the diagram named on the cursor line, otherwise a new one, linked at the cursor once saved.
async function drawioTool() {
  if (wiki.kind === 'fs' && !await writable()) return;
  const line = cm.getLine(cm.getCursor().line);
  const m = /!\[\[([^[\]|#\n]+\.(?:drawio|dio))\s*(?:[#|][^\]]*)?\]\]|!\[[^\]]*\]\(\s*<?([^)>#\s]+\.(?:drawio|dio))/i.exec(line);
  const found = m && resolveFile(safeDecode(m[1] ?? m[2]).trim(), current);
  if (found) { openDrawio(found); return; }
  const name = prompt(t('Name of the new draw.io diagram:'), 'diagram');
  if (!name?.trim()) return;
  const p = freePath(joinPath(dirOf(current), 'images/' + safeName(name.trim().replace(DIO, '')) + '.drawio'));
  openDrawio(p, { doc: cm.getDoc(), sel: cm.getDoc().listSelections() });
}

function openDrawio(path, insert = null) {
  const url = new URL(drawioUrl);
  const dark = document.documentElement.dataset.theme === 'dark';
  for (const [k, v] of Object.entries({ embed: 1, proto: 'json', spin: 1, saveAndExit: 1, noSaveBtn: 1, libraries: 1,
    ui: 'kennedy', dark: dark ? 1 : 0, lang: uiLang, pages: 0, configure: 1 })) url.searchParams.set(k, v);
  const frame = el('iframe', { src: url.href, title: 'draw.io' });
  dio = { path, frame, ready: false, insert };
  $('dioTitle').textContent = path;
  $('dioBody').replaceChildren(frame);
  $('dioDlg').showModal();
}
window.addEventListener('message', e => {
  if (!dio || e.source !== dio.frame.contentWindow || typeof e.data !== 'string') return;
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  onDrawio(dio, msg).catch(fail);
});
// One page per diagram (the wiki shows one): no page tabs, no page menus, and an extra page is dropped on save.
const DRAWIO_CONFIG = {
  css: '.geTabContainer, .gePageOverviewBtn { display: none !important; }',
  hideMenus: ['pages'],
  hideMenuItems: ['insertPage', 'insertPageGroup', 'duplicatePage', 'removePage', 'renamePage', 'movePage', 'deleteAllPages',
    'sortPages', 'pageTabs', 'pageOverview', 'previousPage', 'nextPage'],
};
// Keeps the first page of a file of several.
function firstPageOnly(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml'), pages = doc.querySelectorAll('mxfile > diagram');
  if (pages.length < 2) return null;
  for (const p of [...pages].slice(1)) p.remove();
  return new XMLSerializer().serializeToString(doc);
}
function toDrawio(d, msg) { d.frame.contentWindow?.postMessage(JSON.stringify(msg), '*'); }
async function onDrawio(d, msg) {
  if (msg.event === 'configure') toDrawio(d, { action: 'configure', config: DRAWIO_CONFIG });
  else if (msg.event === 'init') {
    const f = files.get(d.path)?.file;
    toDrawio(d, { action: 'load', xml: f ? await f.text() : '', title: baseName(d.path), autosave: 0 });
    d.ready = true;
  } else if (msg.event === 'save' && typeof msg.xml === 'string') {
    const one = firstPageOnly(msg.xml);
    await putFile(d.path, new Blob([one ?? msg.xml], { type: 'application/xml' }));
    renderTree();
    if (d.insert) {
      const { doc, sel } = d.insert;
      d.insert = null;
      if (editing && cm.getDoc() === doc) {
        doc.setSelections(sel);
        const dir = dirOf(doc.path);
        insertBlock(`![[${!dir ? d.path : d.path.startsWith(dir + '/') ? d.path.slice(dir.length + 1) : '/' + d.path}]]`);
      }
    }
    const pane = $('viewPane'), top = pane.scrollTop;
    render();
    pane.scrollTop = top;
    status(one ? t('Only the first page of the diagram is kept.') : t('Diagram saved: {path}', { path: d.path }), !!one);
    if (msg.exit) $('dioDlg').close();
    else toDrawio(d, { action: 'status', message: '', modified: false });
  } else if (msg.event === 'exit') $('dioDlg').close();
}
$('dioClose').onclick = () => {
  if (!dio?.ready || confirm(t('Close draw.io? Unsaved changes are lost.'))) $('dioDlg').close();
};
$('dioDlg').addEventListener('cancel', e => { e.preventDefault(); $('dioClose').click(); });
$('dioDlg').addEventListener('close', () => { $('dioBody').replaceChildren(); dio = null; if (editing) cm.focus(); });

/* ---------- Diagram editor ---------- */

const DIAGRAMS = [
  ['Flowchart', 'flowchart LR\n    A[Start] --> B{Choice}\n    B -->|Yes| C[Do it]\n    B -->|No| D[Skip]'],
  ['Sequence diagram', 'sequenceDiagram\n    Alice->>Bob: Hello Bob\n    Bob-->>Alice: Hi Alice'],
  ['Class diagram', 'classDiagram\n    Animal <|-- Dog\n    class Animal {\n        +String name\n        +move()\n    }'],
  ['State diagram', 'stateDiagram-v2\n    [*] --> Draft\n    Draft --> Review\n    Review --> Draft\n    Review --> Done\n    Done --> [*]'],
  ['Entity relationship', 'erDiagram\n    CUSTOMER ||--o{ ORDER : places\n    ORDER ||--|{ LINE : contains'],
  ['Gantt chart', 'gantt\n    dateFormat YYYY-MM-DD\n    section Work\n    Design :a1, 2026-01-05, 7d\n    Build  :after a1, 10d'],
  ['Pie chart', 'pie\n    "A" : 40\n    "B" : 35\n    "C" : 25'],
  ['Mind map', 'mindmap\n  root((Topic))\n    Idea A\n      Detail\n    Idea B'],
];
// Snippets offered for each kind of diagram: [label, text, text to select]. $1 is replaced by a fresh id.
// A snippet marked 'child' goes one level deeper than the line of the caret.
const SNIPPETS = {
  flowchart: [['Node', '$1[Text]', 'Text'], ['Decision', '$1{Question?}', 'Question?'], ['Link', 'A --> B', 'A'],
    ['Labelled link', 'A -->|label| B', 'label'], ['Subgraph', 'subgraph $1[Title]\n    A\nend', 'Title']],
  sequence: [['Participant', 'participant Name', 'Name'], ['Actor', 'actor User', 'User'], ['Message', 'Alice->>Bob: Message', 'Message'],
    ['Reply', 'Bob-->>Alice: Reply', 'Reply'], ['Note', 'Note right of Alice: Note', 'Note'],
    ['Loop', 'loop Every minute\n    Alice->>Bob: Ping\nend', 'Every minute'],
    ['Alternative', 'alt Success\n    Bob->>Alice: OK\nelse Failure\n    Bob->>Alice: Error\nend', 'Success']],
  class: [['Class', 'class $1 {\n    +String name\n    +method()\n}', '$1'], ['Inheritance', 'Parent <|-- Child', 'Parent'],
    ['Composition', 'Whole *-- Part', 'Whole'], ['Association', 'A --> B', 'A']],
  state: [['State', '$1 : Description', 'Description'], ['Transition', 'A --> B', 'A'], ['Start', '[*] --> A', 'A'], ['End', 'A --> [*]', 'A'],
    ['Composite state', 'state $1 {\n    [*] --> Inner\n}', '$1'], ['Note', 'note right of A : Note', 'Note']],
  er: [['Entity', '$1 {\n    string name\n}', '$1'], ['Relationship', 'A ||--o{ B : has', 'has']],
  gantt: [['Section', 'section Section', 'Section'], ['Task', 'Task :t1, 2026-01-05, 3d', 'Task'],
    ['Milestone', 'Milestone :milestone, m1, 2026-01-20, 0d', 'Milestone']],
  pie: [['Slice', '"Label" : 10', 'Label']],
  mindmap: [['Child', 'Idea', 'Idea', 'child'], ['Sibling', 'Idea', 'Idea']],
};
const ID_PREFIX = { flowchart: 'N', class: 'Class', state: 'State', er: 'ENTITY' };
// Flowchart node shapes: [open, close, name], longest openers first. The named ones are offered in the shape menu.
const SHAPES = [
  ['(((', ')))', 'Double circle'], ['((', '))', 'Circle'], ['([', '])', 'Stadium'], ['[[', ']]', 'Subroutine'], ['[(', ')]', 'Database'],
  ['{{', '}}', 'Hexagon'], ['[/', '/]'], ['[/', '\\]'], ['[\\', '\\]'], ['[\\', '/]'], ['>', ']'],
  ['[', ']', 'Rectangle'], ['(', ')', 'Rounded'], ['{', '}', 'Diamond'],
];
const DIRECTIONS = [['TB', 'Top to bottom'], ['LR', 'Left to right'], ['BT', 'Bottom to top'], ['RL', 'Right to left']];

let diagram = null; // the ```mermaid block being edited: { start, end, indent, fence, body }, or null for a new one
let diagramAt = [0, 0]; // the selection of the editor when the dialog was opened
let diagramTimer = 0, diagramN = 0, diagramKindShown = null;
let diagramSel = null; // the selected element: { type: 'node'|'edge'|'text', ast?, k?, id?, from?, to?, text?, range? }
let diagramRename = ''; // id of a node just added, to rename once it is drawn
const view = { s: 1, x: 0, y: 0, fit: true }; // zoom and pan of the preview

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ID_CHAR = /[\p{L}\p{N}_]/u;
const ID_AT = /[\p{L}\p{N}_][\p{L}\p{N}_$]*/uy;

// Every ```mermaid block of a page, indented ones (in lists) included.
function mermaidBlocks(v) {
  return [...v.matchAll(/^([ \t]*)(`{3,}|~{3,})[ \t]*mermaid[ \t]*\n([\s\S]*?)^[ \t]*\2[ \t]*$/gim)].map(m => ({
    start: m.index, end: m.index + m[0].length, indent: m[1], fence: m[2],
    body: m[3].replace(/\n$/, '').split('\n').map(l => l.startsWith(m[1]) ? l.slice(m[1].length) : l).join('\n'),
  }));
}
// The ```mermaid block that contains pos, if any.
const mermaidAt = (v, pos) => mermaidBlocks(v).find(b => pos >= b.start && pos <= b.end) ?? null;

function diagramKind(src) {
  const head = src.split('\n').find(l => l.trim() && !l.trim().startsWith('%%'))?.trim() ?? '';
  const m = /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap)/.exec(head);
  return m && { flowchart: 'flowchart', graph: 'flowchart', sequenceDiagram: 'sequence', classDiagram: 'class',
    stateDiagram: 'state', erDiagram: 'er', gantt: 'gantt', pie: 'pie', mindmap: 'mindmap' }[m[1]];
}
function freshId(src, prefix = 'N') {
  let n = 1;
  while (new RegExp(`(^|[^\\p{L}\\p{N}_])${escRe(prefix + n)}($|[^\\p{L}\\p{N}_])`, 'u').test(src)) n++;
  return prefix + n;
}
const lineStart = (v, i) => v.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (v, i) => { const j = v.indexOf('\n', i); return j < 0 ? v.length : j; };

/* Flowchart source, read statement by statement: groups of nodes (A & B) joined by links.
   node  { id, start, end, open?, close?, ls?, le? }  ls/le: the label, quotes included
   link  { start, end, ls?, le?, ins }  ins: where a |label| can be inserted
   stmt  { start, end, groups: [{ start, end, nodes }], links, lineStart, lineEnd } */
function fcParse(src) {
  const stmts = [];
  let off = 0;
  src.split('\n').forEach((line, i) => {
    let p = 0;
    if (i === 0 || /^\s*(%%|subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b|accTitle|accDescr)/.test(line)) {
      const h = i === 0 && /^\s*(flowchart|graph)\b[^;]*;?/.exec(line);
      if (!h) { off += line.length + 1; return; }
      p = h[0].length;
    }
    while (p < line.length) {
      const st = fcStatement(line, p, off);
      if (st) { stmts.push(st); p = st.end - off; }
      const semi = line.indexOf(';', p);
      if (semi < 0) break;
      p = semi + 1;
    }
    off += line.length + 1;
  });
  for (const st of stmts) { st.lineStart = lineStart(src, st.start); st.lineEnd = lineEnd(src, st.start); }
  return stmts;
}
function fcStatement(line, p, off) {
  const ws = () => { while (p < line.length && /[ \t]/.test(line[p])) p++; };
  const node = () => {
    ws();
    ID_AT.lastIndex = p;
    const m = ID_AT.exec(line);
    if (!m) return null;
    const n = { id: m[0], start: off + p };
    p += m[0].length;
    const sh = SHAPES.find(([o]) => line.startsWith(o, p));
    if (sh) {
      const o = sh[0], q = p + o.length;
      const closers = SHAPES.filter(x => x[0] === o).map(x => x[1]);
      let from = q;
      if (line[q] === '"') { const e = line.indexOf('"', q + 1); if (e > 0) from = e + 1; }
      const hits = closers.map(c => [c, line.indexOf(c, from)]).filter(h => h[1] >= 0).sort((a, b) => a[1] - b[1]);
      if (hits.length) {
        const [c, at] = hits[0];
        Object.assign(n, { open: o, close: c, ls: off + q, le: off + at });
        p = at + c.length;
      }
    }
    const cls = /^:::[\w-]+/.exec(line.slice(p));
    if (cls) p += cls[0].length;
    n.end = off + p;
    return n;
  };
  const group = () => {
    const g = { start: off + p, nodes: [] };
    for (;;) {
      const n = node();
      if (!n) return g.nodes.length ? g : null;
      if (!g.nodes.length) g.start = n.start;
      g.nodes.push(n);
      g.end = n.end;
      const save = p;
      ws();
      if (line[p] === '&') { p++; continue; }
      p = save;
      return g;
    }
  };
  const link = () => {
    const save = p;
    ws();
    const rest = line.slice(p);
    let m = /^(<?(?:--|==|-\.))[ \t]+(.*?)[ \t]+(-{2,}[>ox]|={2,}[>ox]|\.-+>|-{3,}|={3,}|\.-+)/.exec(rest);
    if (m) {
      const ls = off + p + m[1].length + rest.slice(m[1].length).search(/\S/);
      const l = { start: off + p, end: off + p + m[0].length, ls, le: ls + m[2].length, text: true };
      l.ins = l.end;
      p += m[0].length;
      return l;
    }
    m = /^(<?(?:-{2,}|={2,}|-\.+-|~{3,})[>ox]?)(?:[ \t]*\|([^|]*)\|)?/.exec(rest);
    if (!m) { p = save; return null; }
    const l = { start: off + p, end: off + p + m[0].length, ins: off + p + m[1].length };
    if (m[2] != null) { l.le = l.end - 1; l.ls = l.le - m[2].length; }
    p += m[0].length;
    return l;
  };
  const first = group();
  if (!first) return null;
  const st = { start: first.start, groups: [first], links: [] };
  for (;;) {
    const save = p, l = link();
    if (!l) break;
    const g = group();
    if (!g) { p = save; break; }
    st.links.push(l);
    st.groups.push(g);
  }
  st.end = st.groups.at(-1).end;
  return st;
}
const fcRefs = stmts => stmts.flatMap(st => st.groups.flatMap(g => g.nodes));
function fcNodeDef(stmts, id) {
  const refs = fcRefs(stmts).filter(n => n.id === id);
  return refs.find(n => n.open) ?? refs[0] ?? null;
}
// The links of the source in order: { st, i, from, to, link, start, end }.
function fcEdges(stmts) {
  const out = [];
  for (const st of stmts)
    st.links.forEach((link, i) => {
      for (const a of st.groups[i].nodes) for (const b of st.groups[i + 1].nodes)
        out.push({ st, i, from: a.id, to: b.id, link, start: a.start, end: b.end });
    });
  return out;
}
// Rewrites a statement without the node drop and/or cut at the link cut. Empty pieces disappear, and so does
// a piece left with a single plain node that the other statements already name.
function fcRebuild(src, stmts, st, drop, cut = -1) {
  const elsewhere = new Set(fcRefs(stmts.filter(x => x !== st)).map(n => n.id));
  const runs = [];
  let run = '', only = null;
  const flush = () => { if (run && !(only && !only.open && elsewhere.has(only.id))) runs.push(run); run = ''; };
  st.groups.forEach((g, i) => {
    const keep = g.nodes.filter(n => n.id !== drop);
    const text = keep.length === g.nodes.length ? src.slice(g.start, g.end) : keep.map(n => src.slice(n.start, n.end)).join(' & ');
    if (!text || i - 1 === cut) flush();
    if (!text) return;
    only = run ? null : keep.length === 1 ? keep[0] : null;
    run += run ? ' ' + src.slice(st.links[i - 1].start, st.links[i - 1].end) + ' ' + text : text;
  });
  flush();
  const indent = /^[ \t]*/.exec(src.slice(st.lineStart))[0];
  return runs.join('\n' + indent);
}
// Applies statement replacements, from the end, removing lines left empty.
function fcApply(src, reps) {
  for (const [st, text] of reps.sort((a, b) => b[0].start - a[0].start)) {
    let s = st.start, e = st.end;
    if (!text && !src.slice(st.lineStart, s).trim() && !src.slice(e, st.lineEnd).replace(/^\s*;?/, '').trim()) {
      s = st.lineStart;
      e = Math.min(src.length, st.lineEnd + 1);
      if (e === src.length && s > 0 && src[e - 1] !== '\n') s--;
    }
    src = src.slice(0, s) + text + src.slice(e);
  }
  return src;
}
function fcLabel(text) {
  return /[[\](){}|"<>;#]/.test(text) ? '"' + text.replace(/"/g, '#quot;') + '"' : text;
}
const unquote = s => /^".*"$/s.test(s) ? s.slice(1, -1).replace(/#quot;/g, '"') : s;

/* ---------- Diagram editor: source editor ---------- */

// A small CodeMirror mode for Mermaid: diagram types, keywords, links, strings, comments, %%{init}%% directives.
// Text in brackets and after ':' is the label of something: no keywords there.
const MMD_TYPES = /^(?:flowchart|graph|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|journey|gitGraph|timeline|quadrantChart|requirementDiagram|C4\w+|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|packet(?:-beta)?|architecture(?:-beta)?|kanban|radar(?:-beta)?|treemap(?:-beta)?)\b/;
const MMD_KEYWORDS = new Set(('subgraph end direction TB TD BT RL LR participant actor as loop alt else opt par and critical break rect ' +
  'note Note over left right of activate deactivate autonumber title section dateFormat axisFormat tickInterval excludes includes ' +
  'todayMarker class classDef style linkStyle click callback call href state namespace accTitle accDescr showData').split(' '));
const MMD_LINK = /^[<|}{*]{0,2}[-=.~]+(?:>>|\|>|[>)*]|[o|][|{}]|[ox](?![\p{L}\p{N}_]))?/u;
CodeMirror.defineMode('mermaid', () => ({
  startState: () => ({ depth: 0, label: false, head: true, front: false, kind: '' }),
  copyState: st => ({ ...st }),
  blankLine: st => { st.label = false; },
  lineComment: '%%',
  token(stream, st) {
    if (stream.sol()) {
      st.label = false;
      st.depth = 0;
      // Front matter (--- title: ... ---) before the diagram.
      if (stream.match(/^---\s*$/)) { st.front = st.head && !st.front; return 'meta'; }
      if (st.front) { stream.skipToEnd(); return 'meta'; }
    }
    if (stream.eatSpace()) return null;
    if (stream.match(/^%%\{.*?\}%%/)) return 'meta';
    if (stream.match('%%')) { stream.skipToEnd(); return 'comment'; }
    if (st.head) {
      st.head = false;
      const m = stream.match(MMD_TYPES);
      if (m) { st.kind = m[0]; return 'def'; }
    }
    if (stream.match(/^"[^"]*"?/)) return 'string';
    if (stream.match(/^`[^`]*`?/)) return 'string';
    const ch = stream.peek();
    if (!st.label && /[<\-=.~|}{*]/.test(ch)) {
      const m = stream.match(MMD_LINK, false);
      if (m && m[0].length >= 2 && /[-=~]|\.\./.test(m[0])) { stream.match(MMD_LINK); return 'operator'; }
    }
    if (ch === '|' && stream.match(/^\|[^|\n]*\|/)) return 'string';
    if (/[[({]/.test(ch)) { stream.next(); st.depth++; return 'bracket'; }
    if (/[\])}]/.test(ch)) { stream.next(); st.depth = Math.max(0, st.depth - 1); return 'bracket'; }
    if (stream.match(':::')) return 'operator';
    if (ch === ':' && !st.depth) { stream.next(); st.label = true; return 'operator'; }
    if (stream.match(/^\d+(?:\.\d+)?(?:[a-z]{1,2}\b)?/)) return 'number';
    if (stream.match(/^[\p{L}_$][\p{L}\p{N}_$]*/u)) {
      return !st.depth && !st.label && st.kind !== 'mindmap' && MMD_KEYWORDS.has(stream.current()) ? 'keyword' : null;
    }
    stream.next();
    return null;
  },
}));
const mcm = CodeMirror($('mmdSource'), {
  value: '', mode: 'mermaid', keyMap: 'vscode', configureMouse: mouseConfig,
  lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false,
  styleActiveLine: { nonEmpty: true }, matchBrackets: true, autoCloseBrackets: '()[]{}""',
  highlightSelectionMatches: { showToken: /[\p{L}\p{N}_]/u, minChars: 2, delay: 150 },
  spellcheck: false, screenReaderLabel: 'Mermaid source', inputStyle: 'textarea',
  extraKeys: {
    'Enter': 'newlineAndIndent', 'Ctrl-Enter': () => applyDiagram(), 'Cmd-Enter': () => applyDiagram(),
    // Escape closes the dialog, unless there are several cursors.
    'Esc': c => c.listSelections().length > 1 ? c.execCommand('singleSelectionTop') : $('mmdDlg').close(),
    // Markdown commands of the page editor: nothing here.
    [MAC ? 'Cmd-B' : 'Ctrl-B']: () => {}, [MAC ? 'Cmd-I' : 'Ctrl-I']: () => {}, [MAC ? 'Cmd-P' : 'Ctrl-P']: () => {},
  },
});

/* ---------- Diagram editor: dialog ---------- */

function fillDiagramKinds() {
  $('mmdKind').replaceChildren(new Option(t('Start from a template'), ''), ...DIAGRAMS.map(([name], i) => new Option(t(name), i)));
  $('mmdShape').replaceChildren(new Option(t('Shape'), ''), ...SHAPES.filter(s => s[2]).map(s => new Option(t(s[2]), s[0] + ' ' + s[1])));
  diagramKindShown = null;
  if ($('mmdDlg').open) fillSnippets();
}
function openDiagram() {
  const ta = edGet();
  diagram = mermaidAt(ta.value, ta.selectionStart);
  diagramAt = [ta.selectionStart, ta.selectionEnd];
  errorLine = null;
  mcm.swapDoc(CodeMirror.Doc(diagram ? diagram.body : DIAGRAMS[0][1], 'mermaid')); // its own undo history
  $('mmdApply').textContent = diagram ? t('Apply') : t('Insert');
  $('mmdKind').value = '';
  $('mmdCanvas').replaceChildren();
  $('mmdError').hidden = true;
  diagramSel = null;
  diagramRename = '';
  view.fit = true;
  diagramKindShown = null;
  fillSnippets();
  placeMini();
  $('mmdDlg').showModal();
  mcm.refresh();
  mcm.focus();
  previewDiagram();
}
// From a diagram of the page: edit the block it comes from, in its own page.
function editDiagramIn(file, src, nth) {
  if (file !== current) { go(file); onHash(); }
  setEditing(true, true);
  if (!editing) return;
  const ta = edGet(), norm = s => s.replace(/[ \t]+$/gm, '').trim();
  const same = mermaidBlocks(ta.value).filter(b => norm(b.body) === norm(src));
  const b = same[Math.min(nth, same.length - 1)];
  if (!b) return;
  cm.focus();
  edSelect(b.start);
  openDiagram();
}
function applyDiagram() {
  const src = mcm.getValue().replace(/\s+$/, '');
  $('mmdDlg').close();
  if (diagram) {
    const ind = diagram.indent, body = src.split('\n').map(l => l ? ind + l : l).join('\n');
    replaceRange(diagram.start, diagram.end, `${ind}${diagram.fence}mermaid\n${body}\n${ind}${diagram.fence}`);
  } else {
    edSelect(...diagramAt);
    insertBlock('```mermaid\n' + src + '\n```');
  }
}

/* ---------- Diagram editor: source ---------- */

// Replaces [start, end) of the diagram source, keeping the undo history, then draws at once.
function mmdReplace(start, end, text, selStart = start + text.length, selEnd = selStart) {
  mcm.focus();
  mcm.operation(() => {
    mcm.replaceRange(text, mcm.posFromIndex(start), mcm.posFromIndex(end), '*mmd');
    mcm.setSelection(mcm.posFromIndex(selStart), mcm.posFromIndex(selEnd));
  });
  showSourceSel();
  diagramChanged();
  previewDiagram();
}
// Replaces the whole source with next, as one undo step on the part that differs.
function mmdSetText(next, selStart, selEnd) {
  const cur = mcm.getValue();
  if (next === cur) return;
  let a = 0, b = 0;
  while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
  while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  mmdReplace(a, cur.length - b, next.slice(a, next.length - b), selStart, selEnd);
}
// The selection of the source (the main one), in the shape of a textarea's: offsets into value.
function mmdGet() {
  return { value: mcm.getValue(), selectionStart: mcm.indexFromPos(mcm.getCursor('from')), selectionEnd: mcm.indexFromPos(mcm.getCursor('to')) };
}
function selectSource(start, end) {
  mcm.focus();
  mcm.setSelection(mcm.posFromIndex(start), mcm.posFromIndex(end));
  showSourceSel();
}
// Scrolls the selection of the source into view.
function showSourceSel() {
  mcm.scrollIntoView({ from: mcm.getCursor('from'), to: mcm.getCursor('to') }, 40);
}
function selectLine(n) {
  if (n < 0 || n >= mcm.lineCount()) return;
  const line = mcm.getLine(n);
  mcm.focus();
  mcm.setSelection(Pos(n, /^\s*/.exec(line)[0].length), Pos(n, line.length));
  showSourceSel();
}
// Marks the line of the error of the diagram (1-based; 0 for none).
let errorLine = null; // its line handle
function markErrorLine(n) {
  if (errorLine) mcm.removeLineClass(errorLine, 'background', 'mmd-errline');
  errorLine = n > 0 && n <= mcm.lineCount() ? mcm.addLineClass(n - 1, 'background', 'mmd-errline') : null;
}

function fillSnippets() {
  const src = mcm.getValue(), kind = diagramKind(src);
  if (kind !== diagramKindShown) {
    diagramKindShown = kind;
    $('mmdSnips').replaceChildren(...(SNIPPETS[kind] ?? []).map(sn =>
      el('button', { type: 'button', onclick: () => insertSnippet(sn) }, t(sn[0]))));
    if (kind === 'flowchart') {
      const dir = el('select', { id: 'mmdDir', 'aria-label': t('Direction'), title: t('Direction'), onchange: () => setDirection(dir.value) },
        ...DIRECTIONS.map(([v, name]) => new Option(`${v} – ${t(name)}`, v)));
      $('mmdSnips').append(dir);
    }
  }
  const dir = $('mmdDir');
  if (dir) {
    const d = /^\s*(?:flowchart|graph)[ \t]+(\w+)/m.exec(src)?.[1] ?? 'TB';
    dir.value = d === 'TD' ? 'TB' : d;
  }
}
function insertSnippet([, text, sel, child]) {
  const ta = mmdGet(), v = ta.value, kind = diagramKind(v);
  const id = text.includes('$1') ? freshId(v, ID_PREFIX[kind] ?? 'N') : '';
  text = text.replaceAll('$1', id);
  sel = sel.replaceAll('$1', id);
  const ls = lineStart(v, ta.selectionStart), le = lineEnd(v, ta.selectionStart), line = v.slice(ls, le);
  let indent = /^[ \t]*/.exec(line)[0];
  if (ls === 0) indent = kind === 'mindmap' ? '  ' : '    ';
  if (child) indent += '  ';
  const body = text.split('\n').map(l => indent + l).join('\n');
  const blank = !line.trim() && ls > 0;
  const at = blank ? ls : le, ins = blank ? body : '\n' + body;
  const s = at + ins.indexOf(sel);
  mmdReplace(at, le, ins, s, s + sel.length);
}
function setDirection(dir) {
  const v = mcm.getValue(), m = /^(\s*(?:flowchart|graph))([ \t]+(?:TB|TD|BT|RL|LR)\b)?/.exec(v);
  if (!m) return;
  mmdReplace(m[1].length, m[0].length, ' ' + dir);
}

/* ---------- Diagram editor: preview ---------- */

async function previewDiagram() {
  clearTimeout(diagramTimer);
  const n = ++diagramN, src = mcm.getValue(), canvas = $('mmdCanvas');
  fillSnippets();
  if (!src.trim()) { canvas.replaceChildren(); showDiagramError(null); placeMini(); return; }
  let svg;
  try { svg = await mermaidSvg(src); }
  catch (err) {
    if (n !== diagramN) return;
    canvas.classList.add('stale');
    showDiagramError(err);
    placeMini();
    return;
  }
  if (n !== diagramN) return;
  canvas.classList.remove('stale');
  showDiagramError(null);
  canvas.innerHTML = svg;
  const s = canvas.querySelector('svg'), vb = s?.viewBox.baseVal;
  if (vb?.width) { s.setAttribute('width', vb.width); s.setAttribute('height', vb.height); s.style.maxWidth = 'none'; }
  if (view.fit) fitDiagram(); else applyView();
  markSelection();
  highlightCaret();
  const added = diagramRename;
  diagramRename = '';
  if (added && astElement('n:' + added)) { selectTarget({ type: 'node', ast: 'n:' + added, k: 0, id: added }, false); startRename(); }
}
function showDiagramError(err) {
  const bar = $('mmdError');
  bar.hidden = !err;
  if (!err) { markErrorLine(0); return; }
  const msg = err.message || String(err);
  const line = err.hash?.loc?.first_line ?? +(/\bline (\d+)/i.exec(msg)?.[1] || 0);
  markErrorLine(line);
  bar.textContent = t('Diagram error: {message}', { message: msg });
  bar.dataset.line = line || '';
  bar.title = line ? t('Go to line {n}', { n: line }) : '';
  bar.classList.toggle('link', !!line);
}

function applyView() {
  $('mmdCanvas').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  placeMini();
}
function fitDiagram() {
  const s = $('mmdCanvas').querySelector('svg'), box = $('mmdView');
  view.fit = true;
  if (!s) return;
  const w = +s.getAttribute('width') || s.getBBox().width, h = +s.getAttribute('height') || s.getBBox().height;
  const pw = box.clientWidth - 32, ph = box.clientHeight - 32;
  view.s = Math.max(.1, Math.min(1, pw / w, ph / h));
  view.x = (box.clientWidth - w * view.s) / 2;
  view.y = Math.max(16, (box.clientHeight - h * view.s) / 2);
  applyView();
}
const zoom100 = () => zoomAt(1 / view.s);
function zoomAt(f, cx, cy) {
  const box = $('mmdView');
  cx ??= box.clientWidth / 2;
  cy ??= box.clientHeight / 2;
  const s = Math.min(8, Math.max(.1, view.s * f));
  view.x = cx - (cx - view.x) * s / view.s;
  view.y = cy - (cy - view.y) * s / view.s;
  view.s = s;
  view.fit = false;
  applyView();
}

/* ---------- Diagram editor: editing on the diagram ---------- */

const astElement = (ast, k = 0) => [...$('mmdCanvas').querySelectorAll('[data-ast]')].filter(x => x.dataset.ast === ast)[k] ?? null;
// What a click on the preview designates.
function svgTarget(node) {
  const canvas = $('mmdCanvas');
  if (!node || !canvas.contains(node)) return null;
  let g = node.closest('[data-ast]');
  const lab = node.closest('.edgeLabel[data-id]');
  if (lab) g = [...canvas.querySelectorAll('[data-ast][data-id]')].find(x => x.dataset.id === lab.dataset.id && x !== lab) ?? g;
  if (g && canvas.contains(g)) {
    const ast = g.dataset.ast, i = ast.indexOf(':'), kind = ast.slice(0, i), rest = ast.slice(i + 1);
    const k = [...canvas.querySelectorAll('[data-ast]')].filter(x => x.dataset.ast === ast).indexOf(g);
    if (kind === 'n' || kind === 'p') return { type: 'node', ast, k, id: rest };
    if (kind === 'e' || kind === 'm') { const [from, to] = rest.split('>'); return { type: 'edge', ast, k, from, to }; }
  }
  const text = node.closest('text, foreignObject, span, p')?.textContent.trim();
  return text ? { type: 'text', text } : null;
}
const isFlowchart = () => diagramKind(mcm.getValue()) === 'flowchart';
function wordAt(v, word, from = 0) {
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${escRe(word)})(?=$|[^\\p{L}\\p{N}_])`, 'gu');
  re.lastIndex = from;
  const m = re.exec(v);
  return m ? m.index + m[1].length : -1;
}
// The part of the source that defines the target: [start, end], or null.
function sourceRange(tg) {
  const v = mcm.getValue(), body = v.indexOf('\n') + 1;
  const lineOf = i => { const s = lineStart(v, i); return [s + /^\s*/.exec(v.slice(s))[0].length, lineEnd(v, i)]; };
  if (isFlowchart() && tg.type !== 'text') {
    const stmts = fcParse(v);
    if (tg.type === 'node') { const n = fcNodeDef(stmts, tg.id); if (n) return [n.start, n.end]; }
    else { const e = fcEdges(stmts).filter(x => x.from === tg.from && x.to === tg.to)[tg.k]; if (e) return [e.start, e.end]; }
  }
  if (tg.type === 'node') { const i = wordAt(v, tg.id, body); return i < 0 ? null : lineOf(i); }
  if (tg.type === 'edge') {
    let n = 0;
    for (let s = body; s < v.length; s = lineEnd(v, s) + 1) {
      const line = v.slice(s, lineEnd(v, s)), a = wordAt(line, tg.from), b = a < 0 ? -1 : wordAt(line, tg.to, a + tg.from.length);
      if (b >= 0 && n++ === tg.k) return lineOf(s);
    }
    return null;
  }
  const i = v.indexOf(tg.text, body);
  return i < 0 ? null : [i, i + tg.text.length];
}
function selectTarget(tg, toSource = true) {
  diagramSel = tg;
  if (tg) {
    tg.range = sourceRange(tg);
    if (toSource && tg.range) selectSource(...tg.range);
  }
  markSelection();
}
function markSelection() {
  const canvas = $('mmdCanvas');
  for (const x of canvas.querySelectorAll('.mmd-sel')) x.classList.remove('mmd-sel');
  const g = diagramSel?.ast && astElement(diagramSel.ast, diagramSel.k);
  g?.classList.add('mmd-sel');
  placeMini();
}
// Nodes named on the line of the caret are highlighted.
function highlightCaret() {
  const canvas = $('mmdCanvas'), ids = new Set();
  if (mcm.hasFocus()) {
    const line = mcm.getLine(mcm.getCursor().line);
    for (const w of line.match(/[\p{L}\p{N}_$]+/gu) ?? []) ids.add(w);
  }
  for (const g of canvas.querySelectorAll('[data-ast^="n:"], [data-ast^="p:"]')) g.classList.toggle('mmd-hl', ids.has(g.dataset.ast.slice(2)));
}
// The small toolbar shown over the selected node or link of a flowchart.
function placeMini() {
  const bar = $('mmdMini'), g = diagramSel?.ast && astElement(diagramSel.ast, diagramSel.k);
  bar.hidden = !g || !isFlowchart() || !$('mmdInline').hidden || $('mmdCanvas').classList.contains('stale');
  if (bar.hidden) return;
  const node = diagramSel.type === 'node';
  $('mmdAddNode').hidden = $('mmdShape').hidden = !node;
  $('mmdShape').value = '';
  const r = g.getBoundingClientRect(), box = $('mmdView').getBoundingClientRect();
  const x = Math.min(Math.max(4, r.left - box.left + r.width / 2 - bar.offsetWidth / 2), box.width - bar.offsetWidth - 4);
  let y = r.top - box.top - bar.offsetHeight - 6;
  if (y < 4) y = r.bottom - box.top + 6;
  bar.style.left = x + 'px';
  bar.style.top = Math.min(y, box.height - bar.offsetHeight - 4) + 'px';
}
// Forgets the selection when the source no longer says what it was.
function diagramChanged() {
  if (diagramSel?.range) {
    const ta = mmdGet();
    if (ta.selectionStart !== diagramSel.range[0] || ta.selectionEnd !== diagramSel.range[1]) diagramSel.range = null;
  }
}

// Rename in place: a text field over the element.
function startRename() {
  const tg = diagramSel;
  if (!tg) return;
  const v = mcm.getValue();
  let value = '', g = tg.ast && astElement(tg.ast, tg.k);
  if (isFlowchart() && tg.type !== 'text') {
    const stmts = fcParse(v);
    if (tg.type === 'node') {
      const n = fcNodeDef(stmts, tg.id);
      value = n?.open ? unquote(v.slice(n.ls, n.le)) : tg.id;
    } else {
      const e = fcEdges(stmts).filter(x => x.from === tg.from && x.to === tg.to)[tg.k];
      value = e?.link.ls != null ? unquote(v.slice(e.link.ls, e.link.le)) : '';
      const lab = g && [...$('mmdCanvas').querySelectorAll('.edgeLabel[data-id]')].find(x => x.dataset.id === g.dataset.id);
      if (lab?.textContent.trim()) g = lab;
    }
  } else if (tg.type === 'text') value = tg.text;
  else if (g) value = g.querySelector('text, foreignObject')?.textContent.trim() ?? tg.id ?? '';
  if (!g && tg.type === 'text') return;
  const input = $('mmdInline'), box = $('mmdView').getBoundingClientRect();
  const r = g ? g.getBoundingClientRect() : { left: box.left + 40, top: box.top + 40, width: 160, height: 30 };
  input.hidden = false;
  input.value = value;
  input.dataset.was = value;
  input.style.left = Math.max(4, r.left - box.left + r.width / 2 - 100) + 'px';
  input.style.top = Math.max(4, r.top - box.top + r.height / 2 - 18) + 'px';
  placeMini();
  input.focus();
  input.select();
}
function endRename(ok) {
  const input = $('mmdInline');
  if (input.hidden) return;
  input.hidden = true;
  const text = input.value.trim(), tg = diagramSel;
  if (ok && tg && text !== input.dataset.was) renameTarget(tg, text);
  else { placeMini(); $('mmdView').focus(); }
}
function renameTarget(tg, text) {
  const v = mcm.getValue();
  if (isFlowchart() && tg.type !== 'text') {
    const stmts = fcParse(v);
    if (tg.type === 'node') {
      const n = fcNodeDef(stmts, tg.id);
      if (!n || !text) return;
      if (n.open) mmdReplace(n.ls, n.le, fcLabel(text));
      else mmdReplace(n.end, n.end, `[${fcLabel(text)}]`);
    } else {
      const e = fcEdges(stmts).filter(x => x.from === tg.from && x.to === tg.to)[tg.k];
      if (!e) return;
      const l = e.link;
      if (l.text) {
        if (text) mmdReplace(l.ls, l.le, text.replace(/[|]/g, ''));
        else mmdReplace(l.start, l.end, v.slice(l.le, l.end).trim());
      } else if (l.ls != null) {
        if (text) mmdReplace(l.ls, l.le, fcLabel(text));
        else mmdReplace(l.ins, l.end, '');
      } else if (text) mmdReplace(l.ins, l.ins, `|${fcLabel(text)}|`);
    }
    return;
  }
  const old = tg.type === 'text' ? tg.text : $('mmdInline').dataset.was;
  if (!old || !text) return;
  const body = v.indexOf('\n') + 1, i = v.indexOf(old, body);
  if (i < 0) return;
  if (v.indexOf(old, i + 1) >= 0) { selectSource(i, i + old.length); status(t('This text appears several times: change it in the source.')); return; }
  mmdReplace(i, i + old.length, text);
}
function addLinkedNode() {
  const tg = diagramSel;
  if (tg?.type !== 'node') return;
  const v = mcm.getValue(), refs = fcRefs(fcParse(v)).filter(n => n.id === tg.id);
  const at = refs.length ? lineEnd(v, refs.at(-1).start) : v.replace(/\s+$/, '').length;
  const indent = refs.length ? /^[ \t]*/.exec(v.slice(lineStart(v, at)))[0] || '    ' : '    ';
  const id = freshId(v, 'N');
  diagramRename = id;
  mmdReplace(at, at, `\n${indent}${tg.id} --> ${id}[New]`);
}
function linkNodes(from, to) {
  const v = mcm.getValue(), end = v.replace(/\s+$/, '').length;
  const indent = /^[ \t]*/.exec(v.slice(lineStart(v, end)))[0] || '    ';
  mmdReplace(end, end, `\n${indent}${from} --> ${to}`);
}
function setShape(value) {
  const tg = diagramSel;
  if (tg?.type !== 'node' || !value) return;
  const [open, close] = value.split(' '), v = mcm.getValue(), n = fcNodeDef(fcParse(v), tg.id);
  if (!n) return;
  if (n.open) mmdReplace(n.start + n.id.length, n.end, open + v.slice(n.ls, n.le) + close);
  else mmdReplace(n.end, n.end, open + fcLabel(tg.id) + close);
}
function deleteTarget() {
  const tg = diagramSel;
  if (!tg || !isFlowchart() || tg.type === 'text') return;
  const v = mcm.getValue(), stmts = fcParse(v);
  let next;
  if (tg.type === 'node') next = fcApply(v, stmts.filter(st => st.groups.some(g => g.nodes.some(n => n.id === tg.id))).map(st => [st, fcRebuild(v, stmts, st, tg.id)]));
  else {
    const e = fcEdges(stmts).filter(x => x.from === tg.from && x.to === tg.to)[tg.k];
    if (!e) return;
    next = fcApply(v, [[e.st, fcRebuild(v, stmts, e.st, null, e.i)]]);
  }
  diagramSel = null;
  mmdSetText(next);
  $('mmdView').focus();
}

/* ---------- Diagram editor: events ---------- */

mcm.on('changes', () => {
  diagramChanged();
  fillSnippets();
  clearTimeout(diagramTimer);
  diagramTimer = setTimeout(previewDiagram, 300);
});
mcm.on('keydown', (_, e) => {
  const ta = mmdGet(), r = diagramSel?.range;
  // The source of the selected node is selected: Delete removes the node and its links, F2 renames it.
  const onSel = r && ta.selectionStart === r[0] && ta.selectionEnd === r[1] && mcm.listSelections().length === 1;
  if (onSel && (e.key === 'Delete' || e.key === 'Backspace') && isFlowchart() && diagramSel.type !== 'text') { e.preventDefault(); deleteTarget(); }
  else if (onSel && e.key === 'F2') { e.preventDefault(); startRename(); }
});
mcm.on('cursorActivity', () => { diagramChanged(); highlightCaret(); });
mcm.on('focus', highlightCaret);
mcm.on('blur', highlightCaret);

// Pointer on the preview: click selects, drag pans, Shift+drag from a node to another links them.
let drag = null;
$('mmdView').addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('#mmdMini, .mmdzoom, #mmdInline, #mmdError')) return;
  const tg = svgTarget(e.target), box = $('mmdView').getBoundingClientRect();
  if (e.shiftKey && tg?.type === 'node' && isFlowchart()) {
    drag = { mode: 'link', from: tg.id, x0: e.clientX - box.left, y0: e.clientY - box.top };
    $('mmdView').setPointerCapture(e.pointerId);
    e.preventDefault();
  } else drag = { mode: 'pan', tg, x0: e.clientX, y0: e.clientY, vx: view.x, vy: view.y, moved: false, id: e.pointerId };
});
$('mmdView').addEventListener('pointermove', e => {
  if (!drag) return;
  if (drag.mode === 'link') {
    const box = $('mmdView').getBoundingClientRect(), line = $('mmdWire').firstElementChild;
    $('mmdWire').hidden = false;
    line.setAttribute('x1', drag.x0); line.setAttribute('y1', drag.y0);
    line.setAttribute('x2', e.clientX - box.left); line.setAttribute('y2', e.clientY - box.top);
    return;
  }
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) { drag.moved = true; $('mmdView').setPointerCapture(drag.id); $('mmdView').classList.add('panning'); }
  view.x = drag.vx + dx;
  view.y = drag.vy + dy;
  view.fit = false;
  applyView();
});
$('mmdView').addEventListener('pointerup', e => {
  const d = drag;
  drag = null;
  $('mmdView').classList.remove('panning');
  if (!d) return;
  if (d.mode === 'link') {
    $('mmdWire').hidden = true;
    const tg = svgTarget(document.elementFromPoint(e.clientX, e.clientY));
    if (tg?.type === 'node' && tg.id !== d.from) linkNodes(d.from, tg.id);
  } else if (!d.moved) {
    selectTarget(d.tg);
    if (!d.tg) $('mmdView').focus();
  }
});
$('mmdView').addEventListener('pointercancel', () => { drag = null; $('mmdWire').hidden = true; $('mmdView').classList.remove('panning'); });
$('mmdView').addEventListener('dblclick', e => {
  if (e.target.closest('#mmdMini, .mmdzoom, #mmdInline, #mmdError')) return;
  const tg = svgTarget(e.target);
  if (!tg) return;
  selectTarget(tg, false);
  startRename();
});
$('mmdView').addEventListener('wheel', e => {
  e.preventDefault();
  const box = $('mmdView').getBoundingClientRect();
  zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.clientX - box.left, e.clientY - box.top);
}, { passive: false });
$('mmdView').addEventListener('keydown', e => {
  if (e.target !== $('mmdView')) return;
  if (e.key === '+' || e.key === '=') zoomAt(1.25);
  else if (e.key === '-') zoomAt(0.8);
  else if (e.key === '0') fitDiagram();
  else if (e.key === '1') zoom100();
  else if (e.key === 'Delete' || e.key === 'Backspace') deleteTarget();
  else if (e.key === 'F2' || e.key === 'Enter') startRename();
  else return;
  e.preventDefault();
});
new ResizeObserver(() => { if (view.fit && $('mmdDlg').open) fitDiagram(); else placeMini(); }).observe($('mmdView'));
$('mmdZoomIn').onclick = () => zoomAt(1.25);
$('mmdZoomOut').onclick = () => zoomAt(0.8);
$('mmdFit').onclick = fitDiagram;
$('mmdZoom1').onclick = zoom100;
$('mmdError').onclick = () => { const n = +$('mmdError').dataset.line; if (n) selectLine(n - 1); };
$('mmdAddNode').onclick = addLinkedNode;
$('mmdRename').onclick = startRename;
$('mmdDelete').onclick = deleteTarget;
$('mmdShape').onchange = () => setShape($('mmdShape').value);
$('mmdInline').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); endRename(true); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRename(false); }
});
$('mmdInline').addEventListener('blur', () => endRename(true));
$('mmdKind').onchange = () => {
  const d = DIAGRAMS[$('mmdKind').value];
  $('mmdKind').value = '';
  if (!d) return;
  const cur = mcm.getValue().trim();
  if (cur && !DIAGRAMS.some(x => x[1] === cur) && !confirm(t('Replace the current diagram?'))) return;
  diagramSel = null;
  view.fit = true;
  mmdSetText(d[1], 0, 0);
};
$('mmdDlg').addEventListener('cancel', e => { if (!$('mmdInline').hidden) { e.preventDefault(); endRename(false); } });
$('mmdApply').onclick = applyDiagram;
$('mmdCancel').onclick = $('mmdClose').onclick = () => $('mmdDlg').close();

/* ---------- Files ---------- */

const normalize = text => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const toDisk = e => e.crlf ? e.text.replace(/\n/g, '\r\n') : e.text;

async function entryFrom(path, file, handle) {
  const e = { path, file, handle, mtime: file.lastModified };
  if (MD.test(path)) {
    const raw = await file.text();
    e.crlf = /\r\n/.test(raw);
    e.text = e.base = normalize(raw);
  }
  return e;
}

async function scanDir(dir) {
  const list = [], dirMap = new Map([['', dir]]);
  async function walk(h, prefix) {
    for await (const [name, child] of h.entries()) {
      if (name.startsWith('.') || SKIP.has(name)) continue;
      const p = prefix ? prefix + '/' + name : name;
      if (child.kind === 'directory') { dirMap.set(p, child); await walk(child, p); }
      else list.push([p, child]);
    }
  }
  await walk(dir, '');
  const entries = await Promise.all(list.map(async ([p, h]) => entryFrom(p, await h.getFile(), h)));
  return { entries, dirMap };
}

function setWiki(info, entries, dirMap) {
  for (const e of files.values()) if (e.url) URL.revokeObjectURL(e.url);
  files.clear(); dirs.clear(); openDirs.clear(); titles.clear(); linkCache.clear(); refCache.clear();
  for (const e of entries) files.set(e.path, e);
  if (dirMap) for (const [k, v] of dirMap) dirs.set(k, v);
  wiki = info;
  current = null;
  editing = false;
  document.body.classList.remove('editing');
  resetEditor();
  $('wikiName').title = wiki.name;
  $('wikiName').setAttribute('aria-label', wiki.name);
  $('search').disabled = false;
  $('filter').value = '';
  updateBar();
  const r = parseHash();
  if (r && !files.has(r.path)) history.replaceState(null, '', location.pathname + location.search);
  onHash();
  if (!current) { render(); renderTree(); }
  if (wiki.kind === 'mem' && keeping) keepNow(); else forgetKept();
}

function confirmDiscard() {
  return !unsaved() || (wiki.kind === 'mem' && keeping)
    || confirm(t('Some changes are not saved. Open another wiki anyway?'));
}

async function loadDir(dir) {
  status(t('Reading “{name}”…', { name: dir.name }));
  const { entries, dirMap } = await scanDir(dir);
  setWiki({ kind: 'fs', name: dir.name || t('Wiki'), dir }, entries, dirMap);
  status(t('Pages: {n}', { n: pages().length }));
  idbSet('dir', dir).then(showReopen).catch(() => {});
}

async function loadFiles(list, name) {
  const entries = await Promise.all(list.map(({ path, file }) => entryFrom(path, file)));
  setWiki({ kind: 'mem', name }, entries);
  status(t('Pages: {n}', { n: pages().length }));
}

// Files of a picked folder: their paths start with the folder's name.
function fromPicked(fileList) {
  const list = [];
  let name = t('Wiki');
  for (const f of fileList) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    if (parts.length > 1) name = parts[0];
    const rel = parts.length > 1 ? parts.slice(1) : parts;
    if (rel.some(s => s.startsWith('.') || SKIP.has(s))) continue;
    list.push({ path: rel.join('/'), file: f });
  }
  return { list, name };
}

// Types of the files read from a .zip (a folder gives them): an SVG without its type is not shown as an image.
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown' };
const mimeOf = name => MIME[/\.([^./]+)$/.exec(name)?.[1].toLowerCase()] ?? '';

// A .zip file: stored and deflated entries (ZIP64 and encryption are not supported).
// A single top-level folder becomes the wiki's name and is removed from the paths.
async function readZip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer()), v = new DataView(buf.buffer);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xFFFF); i--)
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error(t('Not a valid .zip file.'));
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const utf8 = new TextDecoder(), list = [];
  for (let k = 0; k < count; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error(t('Not a valid .zip file.'));
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true);
    const time = v.getUint16(p + 12, true), date = v.getUint16(p + 14, true);
    const size = v.getUint32(p + 20, true), nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true), local = v.getUint32(p + 42, true);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error(t('Encrypted .zip files are not supported.'));
    if (method !== 0 && method !== 8) throw new Error(t('Unsupported compression in the .zip file.'));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + size);
    const mtime = new Date(1980 + (date >> 9), (date >> 5 & 15) - 1, date & 31, time >> 11, time >> 5 & 63, (time & 31) * 2).getTime();
    list.push({ name, raw, method, mtime });
  }
  const parts = list.map(x => x.name.split('/').filter(Boolean));
  const top = parts.length && parts.every(s => s.length > 1 && s[0] === parts[0][0]) ? parts[0][0] : null;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const rel = top ? parts[i].slice(1) : parts[i];
    if (!rel.length || rel.some(s => s.startsWith('.') || SKIP.has(s) || s === '__MACOSX')) continue;
    const { raw, method, mtime } = list[i];
    const data = method === 8 ? new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')) : null;
    const body = data ? await new Response(data).blob() : new Blob([raw]);
    out.push({ path: rel.join('/'), file: new File([body], rel.at(-1), { type: mimeOf(rel.at(-1)), lastModified: mtime }) });
  }
  return { list: out, top: top ?? '', name: top || blob.name.replace(/\.zip$/i, '') || t('Wiki') };
}

// A .zip file, written back on save when it comes with a handle (Chromium), otherwise read once ('mem').
async function loadZip(blob, handle) {
  status(t('Reading “{name}”…', { name: blob.name }));
  const { list, name, top } = await readZip(blob);
  if (!list.some(x => MD.test(x.path))) { status(t('No Markdown file in the .zip file.'), true); return; }
  if (!handle) { await loadFiles(list, name); return; }
  const entries = await Promise.all(list.map(({ path, file }) => entryFrom(path, file)));
  setWiki({ kind: 'zip', name, zip: handle, top, mtime: blob.lastModified }, entries);
  status(t('Pages: {n}', { n: pages().length }));
  idbSet('dir', handle).then(showReopen).catch(() => {});
}
// A wiki given by the page address (?wiki=…), when the page is served over HTTP: a .zip file,
// or a folder whose server lists its files (python http.server, nginx autoindex, Apache).
async function fetchOk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(t('Could not read “{name}”.', { name: decodeURIComponent(url.pathname) }));
  return r;
}
async function loadUrl(value) {
  const url = new URL(value, location.href);
  if (!/^https?:$/.test(url.protocol)) { status(t('Opening from the address needs the page to be served over HTTP.'), true); return; }
  const last = p => decodeURIComponent(p.replace(/\/+$/, '').split('/').pop() || '');
  if (/\.zip$/i.test(url.pathname)) {
    const name = last(url.pathname);
    status(t('Reading “{name}”…', { name }));
    const blob = await (await fetchOk(url)).blob();
    await loadZip(new File([blob], name, { type: 'application/zip' }));
    return;
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  url.search = url.hash = '';
  const name = last(url.pathname) || url.host;
  status(t('Reading “{name}”…', { name }));
  const found = [], seen = new Set();
  const walk = async (dir, depth) => {
    const html = await (await fetchOk(dir)).text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const a of doc.querySelectorAll('a[href]')) {
      const u = new URL(a.getAttribute('href'), dir);
      u.search = u.hash = '';
      if (u.origin !== dir.origin || !u.pathname.startsWith(dir.pathname) || u.pathname === dir.pathname || seen.has(u.href)) continue;
      seen.add(u.href);
      const rel = u.pathname.slice(url.pathname.length).split('/').filter(Boolean).map(decodeURIComponent);
      if (!rel.length || rel.some(s => s.startsWith('.') || SKIP.has(s))) continue;
      if (u.pathname.endsWith('/')) { if (depth < 20) await walk(u, depth + 1); }
      else if (found.length < 5000) found.push({ u, rel });
    }
  };
  await walk(url, 0);
  if (!found.some(x => MD.test(x.u.pathname))) { status(t('No Markdown file at this address.'), true); return; }
  const list = await Promise.all(found.map(async ({ u, rel }) => {
    const blob = await (await fetchOk(u)).blob();
    return { path: rel.join('/'), file: new File([blob], rel.at(-1), { type: mimeOf(rel.at(-1)) || blob.type }) };
  }));
  await loadFiles(list, name);
}

async function openZip() {
  if (!confirmDiscard()) return;
  if (!window.showOpenFilePicker) { $('zipInput').click(); return; }
  const [h] = await showOpenFilePicker({ id: 'html_md_zip', types: [{ description: 'Zip', accept: { 'application/zip': ['.zip'] } }] });
  await loadZip(await h.getFile(), h);
}

async function openFolder() {
  if (!confirmDiscard()) return;
  if (!window.showDirectoryPicker) { $('dirInput').click(); return; }
  const dir = await showDirectoryPicker({ id: 'html_md', mode: 'readwrite' });
  await loadDir(dir);
}
$('open2').onclick = () => openFolder().catch(fail);
$('dirInput').onchange = () => {
  const { list, name } = fromPicked($('dirInput').files);
  $('dirInput').value = '';
  loadFiles(list, name).catch(fail);
};
$('openZip').onclick = () => openZip().catch(fail);
$('zipInput').onchange = () => {
  const f = $('zipInput').files[0];
  $('zipInput').value = '';
  if (f) loadZip(f).catch(fail);
};
$('blank').onclick = () => {
  if (!confirmDiscard()) return;
  const text = `# ${t('Home')}\n\n${t('This is the first page of your wiki. Click Edit to change it.')}\n`;
  setWiki({ kind: 'mem', name: t('My wiki') }, [{ path: 'index.md', text, base: text, file: null }]);
};

async function showReopen() {
  const dir = window.showDirectoryPicker && await idbGet('dir').catch(() => null);
  for (const id of ['reopen', 'mReopen']) {
    $(id).hidden = !dir;
    if (dir) $(id).lastChild.textContent = t('Reopen “{name}”', { name: dir.name });
  }
}
const reopenHandle = async h => h.kind === 'file' ? loadZip(await h.getFile(), h) : loadDir(h);
$('reopen').onclick = async () => {
  try {
    const dir = await idbGet('dir');
    if (!dir || await dir.requestPermission({ mode: 'readwrite' }) !== 'granted') return;
    await reopenHandle(dir);
  } catch (e) { fail(e); }
};
// At startup, the last folder or .zip opens by itself when the browser kept its permission
// (Chromium: "Allow on every visit"); no prompt without a click.
async function autoReopen() {
  if (!window.showDirectoryPicker) return;
  const h = await idbGet('dir').catch(() => null);
  if (!h || await h.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') !== 'granted') return;
  try { await reopenHandle(h); } catch (e) { console.warn(e); showReopen().catch(() => {}); }
}

// Drop a folder, a .zip file or Markdown files anywhere on the page.
// Files dropped on the editor are added to the wiki and linked from the page instead.
const onEditor = e => editing && $('source').contains(e.target);
document.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.toggle('dropping', !onEditor(e));
  $('source').classList.toggle('dropping', onEditor(e));
});
document.addEventListener('dragleave', e => {
  if (!e.relatedTarget) { document.body.classList.remove('dropping'); $('source').classList.remove('dropping'); }
});
document.addEventListener('drop', async e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.remove('dropping');
  $('source').classList.remove('dropping');
  if (onEditor(e)) {
    const list = [...e.dataTransfer.files].filter(f => f.size || f.type).map(file => ({ file, name: file.name }));
    addFiles(list).catch(fail);
    return;
  }
  // Everything must be taken from the event before the first await.
  const items = [...e.dataTransfer.items].filter(i => i.kind === 'file');
  const handles = items.map(i => i.getAsFileSystemHandle?.());
  const entries = items.map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  const plain = [...e.dataTransfer.files];
  try {
    if (!confirmDiscard()) return;
    if (handles.length === 1 && handles[0]) {
      const h = await handles[0];
      if (h?.kind === 'directory') {
        if (await h.requestPermission({ mode: 'readwrite' }) === 'granted') return await loadDir(h);
      }
      if (h?.kind === 'file' && /\.zip$/i.test(h.name)) return await loadZip(await h.getFile(), h);
    }
    if (plain.length === 1 && /\.zip$/i.test(plain[0].name)) return await loadZip(plain[0]);
    if (entries.length === 1 && entries[0].isDirectory) {
      const list = await readEntries(entries[0], '');
      return await loadFiles(list, entries[0].name);
    }
    const list = entries.length ? (await Promise.all(entries.map(en => readEntries(en, en.isDirectory ? en.name : '')))).flat()
      : plain.map(f => ({ path: f.name, file: f }));
    if (!list.some(x => MD.test(x.path))) { status(t('No Markdown file in what was dropped.'), true); return; }
    await loadFiles(list, t('Wiki'));
  } catch (err) { fail(err); }
});
async function readEntries(entry, prefix) {
  const out = [];
  async function walk(en, p) {
    if (en.isFile) out.push({ path: p, file: await new Promise((ok, ko) => en.file(ok, ko)) });
    else if (en.isDirectory) {
      const reader = en.createReader();
      for (;;) {
        const batch = await new Promise((ok, ko) => reader.readEntries(ok, ko));
        if (!batch.length) break;
        for (const c of batch) if (!c.name.startsWith('.') && !SKIP.has(c.name)) await walk(c, p ? p + '/' + c.name : c.name);
      }
    }
  }
  await walk(entry, entry.isDirectory ? prefix : entry.name);
  return out;
}

/* ---------- Writing ('fs') ---------- */

async function writable() {
  const opts = { mode: 'readwrite' };
  return await wiki.dir.queryPermission(opts) === 'granted' || await wiki.dir.requestPermission(opts) === 'granted';
}
async function dirHandle(path) {
  if (dirs.has(path)) return dirs.get(path);
  const h = await (await dirHandle(dirOf(path))).getDirectoryHandle(baseName(path), { create: true });
  dirs.set(path, h);
  return h;
}
async function writeEntry(e, force = false) {
  if (e.handle && !force && e.mtime) {
    const disk = await e.handle.getFile().catch(() => null);
    if (disk && disk.lastModified !== e.mtime
      && !confirm(t('{path} was changed by another program since it was opened. Overwrite it?', { path: e.path }))) return false;
  }
  e.handle ??= await (await dirHandle(dirOf(e.path))).getFileHandle(baseName(e.path), { create: true });
  const w = await e.handle.createWritable();
  await w.write(toDisk(e));
  await w.close();
  e.base = e.text;
  e.mtime = (await e.handle.getFile()).lastModified;
  return true;
}
async function removeFile(p) {
  await (await dirHandle(dirOf(p))).removeEntry(baseName(p));
}

async function saveAll() {
  if (wiki?.kind === 'zip') { await saveZip(); return; }
  if (wiki?.kind !== 'fs') { if (current && files.get(current)?.text != null) downloadPage(); return; }
  const list = dirtyEntries();
  if (!list.length) { status(t('Nothing to save.')); return; }
  if (!await writable()) return;
  let n = 0;
  for (const e of list) {
    try { if (await writeEntry(e)) n++; } catch (err) { fail(err); }
    changed(e.path);
  }
  renderCrumbs();
  if (n) status(t('Files saved: {n}', { n }));
}
$('save').onclick = () => saveAll().catch(fail);

// The whole wiki is written back into its .zip file, in the folder it was found in.
async function saveZip() {
  if (!unsaved()) { status(t('Nothing to save.')); return; }
  const h = wiki.zip, opts = { mode: 'readwrite' };
  if (await h.queryPermission(opts) !== 'granted' && await h.requestPermission(opts) !== 'granted') return;
  const disk = await h.getFile().catch(() => null);
  if (disk && disk.lastModified !== wiki.mtime
    && !confirm(t('{path} was changed by another program since it was opened. Overwrite it?', { path: h.name }))) return;
  const list = dirtyEntries();
  const blob = await zipBlob(await zipItems(wiki.top ? wiki.top + '/' : ''));
  const w = await h.createWritable();
  await w.write(blob);
  await w.close();
  wiki.mtime = (await h.getFile()).lastModified;
  wiki.touched = false;
  for (const e of list) { e.base = e.text; changed(e.path); }
  updateBar();
  renderCrumbs();
  status(t('Files saved: {n}', { n: files.size }));
}

// When the page comes back to the front, pages changed by another program are read again (unless edited here).
let refreshing = false;
async function refresh() {
  if (wiki?.kind !== 'fs' || refreshing || await wiki.dir.queryPermission({ mode: 'read' }) !== 'granted') return;
  refreshing = true;
  try {
    const { entries, dirMap } = await scanDir(wiki.dir);
    let touched = false;
    const seen = new Set();
    for (const n of entries) {
      seen.add(n.path);
      const o = files.get(n.path);
      if (!o) { files.set(n.path, n); touched = true; continue; }
      if (isDirty(o)) continue;
      if (o.mtime !== n.mtime) { if (o.url) URL.revokeObjectURL(o.url); files.set(n.path, n); touched = true; }
    }
    for (const [p, o] of files) if (!seen.has(p) && o.base != null && !isDirty(o)) { files.delete(p); touched = true; }
    for (const [k, v] of dirMap) dirs.set(k, v);
    if (touched) {
      renderTree();
      if (!editing) render();
    }
  } finally { refreshing = false; }
}
let lastRefresh = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastRefresh < 2000) return;
  lastRefresh = Date.now();
  refresh().catch(fail);
});

/* ---------- Page actions ---------- */

function askPath(message, value) {
  let p = prompt(message, value);
  if (p == null || !p.trim()) return null;
  p = joinPath('', p.trim().replace(/\\/g, '/'));
  if (!p) return null;
  return MD.test(p) ? p : p + '.md';
}

async function createPage(p) {
  if (files.has(p)) { go(p); return; }
  const e = { path: p, text: `# ${pageName(p)}\n\n`, base: null, file: null };
  if (wiki.kind === 'fs') {
    if (!await writable()) return;
    await writeEntry(e, true);
  }
  files.set(p, e);
  for (let d = dirOf(p); d; d = dirOf(d)) openDirs.add(d);
  touch();
  updateBar();
  go(p);
  renderTree();
  setEditing(true);
  cm.setCursor(cm.lastLine(), cm.getLine(cm.lastLine()).length);
}
$('newPage').onclick = () => {
  if (!wiki) return;
  const dir = current ? dirOf(current) : '';
  const p = askPath(t('Name of the new page (folders are separated by /):'), (dir ? dir + '/' : '') + t('New page') + '.md');
  if (p) createPage(p).catch(fail);
};

$('rename').onclick = async () => {
  const e = files.get(current);
  if (!e) return;
  if (e.text == null) { askRenameFile(current); return; }
  const p = askPath(t('New name or location of the page:'), current);
  if (p && p !== current) renamePage(current, p).catch(fail);
};
async function renamePage(old, p) {
  const e = files.get(old);
  if (!e) return;
  if (files.has(p)) { status(t('A page with this name already exists.'), true); renderTree(); return; }
  const ne = { ...e, path: p, handle: null, url: null };
  if (wiki.kind === 'fs') {
    if (!await writable()) { renderTree(); return; }
    await writeEntry(ne, true);
    await removeFile(old);
  }
  files.delete(old);
  files.set(p, ne);
  touch();
  const links = pages().filter(x => linksOf(x).has(old)).length;
  status(links ? t('Renamed. Pages still linking to the old name: {n}', { n: links }) : t('Renamed.'));
  linkCache.clear();
  if (docs.has(old)) { docs.get(old).path = p; docs.set(p, docs.get(old)); docs.delete(old); }
  if (old === current) { go(p); return; }
  renderTree();
  if (!current) return;
  const pane = $('viewPane'), top = pane.scrollTop;
  render();
  pane.scrollTop = top;
}

/* ---------- Renaming files (images, diagrams...) ---------- */

// Path of to relative to the folder dir.
function relPath(dir, to) {
  const a = dir ? dir.split('/') : [], b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...Array(a.length - i).fill('..'), ...b.slice(i)].join('/');
}
// Every reference of a page to a file: { start, end, file, encoded }, file as written (decoded, without #anchor).
// Code is left alone.
const refCache = new Map(); // page -> { text, refs }
function fileRefs(page) {
  const text = files.get(page)?.text ?? '', c = refCache.get(page);
  if (c?.text === text) return c.refs;
  const refs = [];
  const masked = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, m => m.replace(/[^\n]/g, ' ')).replace(/`[^`\n]*`/g, m => ' '.repeat(m.length));
  const add = (start, ref, encoded) => {
    const file = ref.split('#')[0];
    if (!file.trim() || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(file)) return;
    refs.push({ start, end: start + file.length, file: encoded ? safeDecode(file) : file, encoded });
  };
    for (const m of masked.matchAll(/!?\[\[( *)([^[\]\n|#]*[^[\]\n|# ])/g)) add(m.index + m[0].length - m[2].length, m[2], false);
    for (const m of masked.matchAll(/(!?\[(?:\\.|[^\]\n])*\]\(\s*)(<[^>\n]+>|[^)\s]+)/g))
      add(m.index + m[1].length + (m[2][0] === '<' ? 1 : 0), m[2][0] === '<' ? m[2].slice(1, -1) : m[2], true);
    for (const m of masked.matchAll(/(<(?:img|a|source)\b[^>]*?\b(?:src|href)\s*=\s*["'])([^"'\n]+)/gi)) add(m.index + m[1].length, m[2], true);
  for (const m of masked.matchAll(/^( {0,3}\[[^\]\n]+\]:[ \t]*<?)([^\s>]+)/gm)) add(m.index + m[1].length, m[2], true);
  refCache.set(page, { text, refs });
  return refs;
}
// Every reference of the pages to the file old, as edits that point them to np: Map page -> [start, end, text].
// The reference keeps its style (wiki or Markdown link, relative or from the root).
function linkEdits(old, np) {
  const out = new Map();
  for (const page of pages()) {
    const edits = [];
    for (const { start, end, file, encoded } of fileRefs(page)) {
      if (resolveFile(file, page) !== old) continue;
      let r = file.trim().startsWith('/') ? '/' + np : relPath(dirOf(page), np);
      if (encoded) r = r.replace(/[ ()<>%]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      edits.push([start, end, r]);
    }
    if (edits.length) out.set(page, edits.sort((a, b) => b[0] - a[0]));
  }
  return out;
}
// Pages with references that would point to another file, or to none, if the file old became np (null: deleted).
// References to old are left out when it is renamed: they are updated.
function refChanges(old, np) {
  const before = [];
  for (const page of pages()) for (const r of fileRefs(page)) {
    const p = resolveFile(r.file, page);
    if (!(np && p === old)) before.push([page, r.file, p]);
  }
  const saved = [...files];
  files.delete(old);
  if (np) files.set(np, saved.find(x => x[0] === old)[1]);
  try { return [...new Set(before.filter(([page, f, p]) => resolveFile(f, page) !== p).map(x => x[0]))]; }
  finally { files.clear(); for (const [k, v] of saved) files.set(k, v); }
}
// A list of pages for a confirmation message.
const pageList = list => list.sort(collator.compare).slice(0, 12).map(p => '• ' + p).join('\n') + (list.length > 12 ? '\n…' : '');

function askRenameFile(path) {
  const p = prompt(t('New name or location of the file:'), path);
  if (p == null || !p.trim()) return;
  tryRenameFile(path, joinPath('', p.trim().replace(/\\/g, '/')));
}
// New path p of the file path: its extension is kept when left out.
function withExt(path, p) {
  const ext = /\.[^./]+$/.exec(path)?.[0] ?? '';
  return ext && !/\.[^./]+$/.test(baseName(p)) ? p + ext : p;
}
// Renames the file path to p, once the pages whose links change are confirmed.
async function tryRenameFile(path, p) {
  if (!p) return;
  p = withExt(path, p);
  if (p === path) return;
  if (files.has(p)) { status(t('A file with this name already exists.'), true); return; }
  const updated = [...linkEdits(path, p).keys()], moved = refChanges(path, p);
  if (updated.length || moved.length) {
    let msg = t('Rename “{path}” to “{to}”?', { path, to: p });
    if (updated.length) msg += '\n\n' + t('Links that will be updated, in these pages:') + '\n' + pageList(updated);
    if (moved.length) msg += '\n\n' + t('Links that will point to another file or break, in these pages:') + '\n' + pageList(moved);
    if (!confirm(msg)) return;
  }
  await renameFile(path, p).catch(fail);
}
async function renameFile(old, np) {
  const e = files.get(old);
  if (!e || (wiki.kind === 'fs' && !await writable())) return;
  const edits = linkEdits(old, np);
  await putFile(np, e.file);
  if (wiki.kind === 'fs' && e.handle) await removeFile(old);
  if (e.url) URL.revokeObjectURL(e.url);
  files.delete(old);
  let n = 0;
  for (const [page, list] of edits) {
    const pe = files.get(page), d = docs.get(page);
    let text = pe.text;
    for (const [s, end, r] of list) text = text.slice(0, s) + r + text.slice(end);
    n += list.length;
    if (d && d.getValue() === pe.text) for (const [s, end, r] of list) d.replaceRange(r, d.posFromIndex(s), d.posFromIndex(end), '*rename');
    else if (d) d.setValue(text);
    pe.text = text;
    changed(page);
  }
  linkCache.clear();
  renderTree();
  if (current === old) go(np);
  else { const pane = $('viewPane'), top = pane.scrollTop; render(); pane.scrollTop = top; }
  status(t('Renamed. Links updated: {n}', { n }));
}

// Moving a folder: every file under it, and every link whose target would change (from the moved pages, or to the moved files).
function askMoveDir(dir) {
  if (!wiki) return;
  let p = prompt(t('New name or location of the folder:'), dir);
  if (p == null || !p.trim()) return;
  p = joinPath('', p.trim().replace(/\\/g, '/'));
  if (!p || p === dir) return;
  if (p.startsWith(dir + '/')) { status(t('A folder cannot be moved into itself.'), true); return; }
  const map = new Map([...files.keys()].filter(f => f.startsWith(dir + '/')).map(f => [f, p + f.slice(dir.length)]));
  if ([...map.values()].some(f => files.has(f))) { status(t('A file with this name already exists.'), true); return; }
  const edits = moveEdits(map);
  let msg = t('Move the folder “{path}” to “{to}”? Files: {n}', { path: dir, to: p, n: map.size });
  if (edits.size) msg += '\n\n' + t('Links that will be updated, in these pages:') + '\n' + pageList([...edits.keys()].map(x => map.get(x) ?? x));
  if (confirm(msg)) moveDir(dir, p, map, edits).catch(fail);
}
// Edits that keep every reference on its target once the files are moved (map: old path -> new path):
// Map page (old path) -> [start, end, text].
function moveEdits(map) {
  const mv = x => map.get(x) ?? x, refs = [];
  const target = (f, page) => resolveFile(f, page)
    ?? (MD.test(f) || !/\.[a-z0-9]{1,5}$/i.test(baseName(f)) ? resolvePage(f, page) : null);
  // Whether f, read from page, names to by its path (not found from the root or by name only): it must go on doing so.
  const exact = (f, page, to) => {
    const p = joinPath(f.trim().startsWith('/') ? '' : dirOf(page), f.trim());
    return [p, p + '.md', p + '/README.md', p + '/index.md'].includes(to);
  };
  for (const page of pages()) for (const r of fileRefs(page)) {
    const to = target(r.file, page);
    if (to && to !== page) refs.push({ page, r, to, exact: exact(r.file, page, to) });
  }
  const saved = [...files];
  files.clear();
  for (const [k, v] of saved) files.set(mv(k), v);
  const out = new Map();
  try {
    for (const { page, r, to, exact: ex } of refs) {
      const np = mv(page), want = mv(to);
      if (ex ? exact(r.file, np, want) : target(r.file, np) === want) continue;
      let text = r.file.trim().startsWith('/') ? '/' + want : relPath(dirOf(np), want);
      if (r.encoded) text = text.replace(/[ ()<>%]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      if (!out.has(page)) out.set(page, []);
      out.get(page).push([r.start, r.end, text]);
    }
  } finally { files.clear(); for (const [k, v] of saved) files.set(k, v); }
  for (const list of out.values()) list.sort((a, b) => b[0] - a[0]);
  return out;
}
async function moveDir(dir, np, map, edits) {
  if (wiki.kind === 'fs' && !await writable()) return;
  let n = 0;
  for (const [page, list] of edits) { // the links first, in the pages where they are
    const pe = files.get(page), d = docs.get(page);
    let text = pe.text;
    for (const [s, end, r] of list) text = text.slice(0, s) + r + text.slice(end);
    n += list.length;
    if (d && d.getValue() === pe.text) for (const [s, end, r] of list) d.replaceRange(r, d.posFromIndex(s), d.posFromIndex(end), '*rename');
    else if (d) d.setValue(text);
    pe.text = text;
  }
  for (const [old, to] of map) {
    const e = files.get(old);
    if (e.text != null) {
      const ne = { ...e, path: to, handle: null, url: null };
      if (wiki.kind === 'fs') {
        if (e.base != null) { // written as on disk: the links changed above stay to save
          const text = ne.text;
          ne.text = e.base;
          await writeEntry(ne, true);
          ne.text = text;
        }
        if (e.handle) await removeFile(old);
      }
      files.delete(old);
      files.set(to, ne);
      const d = docs.get(old);
      if (d) { d.path = to; docs.delete(old); docs.set(to, d); }
    } else {
      await putFile(to, e.file);
      if (wiki.kind === 'fs' && e.handle) await removeFile(old);
      if (e.url) URL.revokeObjectURL(e.url);
      files.delete(old);
    }
  }
  if (wiki.kind === 'fs') { // the folders left empty; a folder that still holds a hidden file stays
    const gone = [...dirs.keys()].filter(d => d === dir || d.startsWith(dir + '/')).sort((a, b) => b.length - a.length);
    for (const d of gone) {
      await (await dirHandle(dirOf(d))).removeEntry(baseName(d)).catch(() => {});
      dirs.delete(d);
    }
  }
  for (const d of [...openDirs]) if (d === dir || d.startsWith(dir + '/')) { openDirs.delete(d); openDirs.add(np + d.slice(dir.length)); }
  for (let d = dirOf(np); d; d = dirOf(d)) openDirs.add(d);
  touch();
  linkCache.clear();
  updateBar();
  const cur = map.get(current);
  if (cur) { current = cur; history.replaceState(null, '', route(cur)); }
  const pane = $('viewPane'), top = pane.scrollTop;
  render();
  renderTree();
  pane.scrollTop = top;
  status(t('Renamed. Links updated: {n}', { n }));
}

$('delete').onclick = async () => {
  const e = files.get(current);
  if (!e) return;
  const hit = e.text != null ? linkingTo(current) : refChanges(current, null);
  if (!confirm(t('Delete “{path}”? This cannot be undone.', { path: current })
    + (hit.length ? '\n\n' + t('Links that will point to another file or break, in these pages:') + '\n' + pageList(hit) : ''))) return;
  try {
    if (wiki.kind === 'fs' && (e.text != null ? e.base != null : e.handle)) {
      if (!await writable()) return;
      await removeFile(current);
    }
    files.delete(current);
    if (e.url) URL.revokeObjectURL(e.url);
    touch();
    updateBar();
    setEditing(false, true);
    const p = defaultPage();
    p ? go(p) : (history.replaceState(null, '', location.pathname + location.search), current = null, render(), renderTree());
  } catch (err) { fail(err); }
};

function downloadPage() {
  const e = files.get(current);
  if (e?.text != null) download(new Blob([toDisk(e)], { type: 'text/markdown' }), baseName(current));
  else if (e) download(e.file, baseName(current));
}
$('download').onclick = downloadPage;

// The whole wiki as a .zip file. Files already compressed (images, archives...) are stored, the others deflated.
const CRC = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; tbl[n] = c >>> 0; }
  return tbl;
})();
function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
const PACKED = /\.(png|jpe?g|gif|webp|avif|zip|gz|7z|rar|pdf|mp[34]|m4a|ogg|webm|docx|xlsx|pptx|odt|woff2?)$/i;
async function deflate(data) {
  const out = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  return new Uint8Array(out);
}
// Every file of the wiki, as { name, data } with name under prefix ('' or 'folder/').
async function zipItems(prefix) {
  const enc = new TextEncoder(), items = [];
  for (const e of [...files.values()].sort((a, b) => collator.compare(a.path, b.path)))
    items.push({ name: prefix + e.path, data: e.text != null ? enc.encode(toDisk(e)) : new Uint8Array(await e.file.arrayBuffer()) });
  return items;
}
async function zipBlob(items) {
  const enc = new TextEncoder(), parts = [], central = [];
  const d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
  const date = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
  let offset = 0;
  for (const { name, data } of items) {
    const n = enc.encode(name), crc = crc32(data);
    let body = data, method = 0;
    if (data.length > 64 && !PACKED.test(name) && window.CompressionStream) {
      const z = await deflate(data);
      if (z.length < data.length) { body = z; method = 8; }
    }
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, body.length, true); h.setUint32(22, data.length, true); h.setUint16(26, n.length, true);
    parts.push(h, n, body);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, body.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const size = central.reduce((s, x) => s + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, items.length, true); end.setUint16(10, items.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
$('zip').onclick = async () => {
  try {
    const root = wiki.name.replace(/[\\/:*?"<>|]/g, '_');
    download(await zipBlob(await zipItems(root + '/')), root + '.zip');
  } catch (err) { fail(err); }
};

function updateBar() {
  const n = wiki ? dirtyEntries().length : 0;
  $('save').hidden = wiki?.kind !== 'fs' && wiki?.kind !== 'zip';
  $('save').disabled = !n && !wiki?.touched;
  $('saveCount').textContent = n || '';
  $('zip').hidden = !wiki;
  $('mode').textContent = !wiki ? '' : wiki.kind === 'fs' ? t('Folder “{name}”: changes are written to your files when you save.', { name: wiki.name })
    : wiki.kind === 'zip' ? t('File “{name}”: changes are written into the .zip file when you save.', { name: wiki.zip.name })
    : keeping ? t('Changes stay in this browser. Download the wiki as a .zip file to keep a copy.')
      : t('Changes stay in this page only. Download the wiki as a .zip file to keep them.');
}

// Links and buttons inside rendered pages.
$('page').addEventListener('click', e => {
  const b = e.target.closest('button[data-edit]');
  if (b) { e.preventDefault(); go(b.dataset.edit); setEditing(true); }
});

window.addEventListener('beforeunload', e => {
  if (unsaved() && !(wiki.kind === 'mem' && keeping)) e.preventDefault();
});

document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); if (wiki) saveAll().catch(fail); }
  else if (k === 'e' && wiki && current) { e.preventDefault(); setEditing(!editing); }
  else if (k === 'k' && wiki && !e.shiftKey && !cm.hasFocus()) { e.preventDefault(); $('search').focus(); $('search').select(); }
});

/* ---------- Browser storage (optional, off by default) ---------- */

let keeping = false;
try { keeping = localStorage.getItem('html_md.keep') === '1'; } catch { /* not remembered */ }
function idb() {
  return new Promise((ok, ko) => {
    if (!window.indexedDB) { ko(new Error('IndexedDB unavailable')); return; }
    const rq = indexedDB.open('html_md', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => ko(rq.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  try {
    return await new Promise((ok, ko) => {
      const tx = db.transaction('kv', mode), rq = fn(tx.objectStore('kv'));
      tx.oncomplete = () => ok(rq.result);
      tx.onerror = tx.onabort = () => ko(tx.error);
    });
  } finally { db.close(); }
}
const idbGet = k => idbDo('readonly', s => s.get(k));
const idbSet = (k, v) => idbDo('readwrite', s => s.put(v, k));
const idbDel = k => idbDo('readwrite', s => s.delete(k));

let keepTimer = 0;
// Files added, renamed or deleted: a .zip must be written again.
function touch() {
  if (wiki?.kind === 'zip') { wiki.touched = true; updateBar(); }
  keepSoon();
}
function keepSoon() {
  if (!keeping || wiki?.kind !== 'mem') return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(keepNow, 600);
}
function keepNow() {
  clearTimeout(keepTimer);
  keepTimer = 0;
  if (!keeping || wiki?.kind !== 'mem') return;
  const data = { name: wiki.name, files: [...files.values()].map(e => ({ path: e.path, text: e.text, base: e.base, crlf: e.crlf, file: e.text == null ? e.file : null })) };
  idbSet('wiki', data).catch(fail);
}
function forgetKept() { idbDel('wiki').catch(() => {}); }
async function restoreKept() {
  const data = await idbGet('wiki');
  if (!data) return false;
  setWiki({ kind: 'mem', name: data.name }, data.files);
  return true;
}
window.addEventListener('pagehide', () => { if (keepTimer) keepNow(); });

$('keep').checked = keeping;
$('keepBox').hidden = $('keepBox').nextElementSibling.hidden = $('keepReset').hidden = !window.indexedDB;
$('keep').onchange = () => {
  keeping = $('keep').checked;
  try { keeping ? localStorage.setItem('html_md.keep', '1') : localStorage.removeItem('html_md.keep'); } catch { /* not remembered */ }
  if (keeping) keepNow(); else forgetKept();
  updateBar();
};
$('keepReset').onclick = () => {
  if (!confirm(t('Erase what this page keeps in the browser (kept wiki, last folder)? The open wiki stays on screen.'))) return;
  clearTimeout(keepTimer);
  keepTimer = 0;
  new Promise((ok, ko) => {
    const rq = indexedDB.deleteDatabase('html_md');
    rq.onsuccess = ok; rq.onerror = () => ko(rq.error);
  }).then(() => { status(t('Browser storage cleared.')); showReopen(); }, fail);
  $('settings').hidePopover?.(); $('settings').classList.remove('open');
};

/* ---------- Layout ---------- */

// Panel widths (px) and toggles, remembered by the browser. Widths are CSS variables: --side-w, --ed-w.
let layout = {};
try { layout = JSON.parse(localStorage.getItem('html_md.layout')) || {}; } catch { /* defaults */ }
const narrow = matchMedia('(max-width: 900px)');
function saveLayout() {
  try { localStorage.setItem('html_md.layout', JSON.stringify(layout)); } catch { /* not remembered */ }
}
function applyLayout() {
  const s = document.documentElement.style;
  for (const k of ['side', 'ed']) layout[k] ? s.setProperty(`--${k}-w`, layout[k] + 'px') : s.removeProperty(`--${k}-w`);
  document.body.classList.toggle('noside', !!layout.noside);
  document.body.classList.toggle('wide', !!layout.wide);
  $('wide').checked = !!layout.wide;
  $('follow').checked = !layout.nofollow;
  document.body.classList.toggle('swap', !!layout.swap);
  $('swap').checked = !!layout.swap;
  document.body.classList.toggle('ext', !!layout.ext);
  $('ext').checked = !!layout.ext;
  $('edopen').checked = !!layout.edopen;
  $('menu').setAttribute('aria-expanded', String(narrow.matches ? document.body.classList.contains('drawer') : !layout.noside));
}
const SPLITS = {
  sideSplit: { key: 'side', min: 160, max: () => 600, size: () => $('side').offsetWidth, sign: 1 },
  edSplit: { key: 'ed', min: 200, max: () => $('work').clientWidth - 200, size: () => $('editorPane').offsetWidth, get sign() { return layout.swap ? -1 : 1; } },
};
function resizePanel(id, w) {
  const c = SPLITS[id];
  layout[c.key] = Math.round(Math.max(c.min, Math.min(w, c.max())));
  applyLayout();
}
for (const [id, c] of Object.entries(SPLITS)) {
  const sp = $(id);
  sp.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = c.size();
    document.body.classList.add('resizing');
    const move = ev => resizePanel(id, w0 + c.sign * (ev.clientX - x0));
    const up = () => {
      sp.removeEventListener('pointermove', move);
      sp.removeEventListener('pointerup', up);
      sp.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing');
      saveLayout();
    };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
    sp.addEventListener('pointercancel', up);
  });
  sp.addEventListener('dblclick', () => { delete layout[c.key]; applyLayout(); saveLayout(); });
  sp.addEventListener('keydown', e => {
    const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!d) return;
    e.preventDefault();
    resizePanel(id, c.size() + c.sign * d);
    saveLayout();
  });
}
// The menu button opens the page list as a drawer on narrow screens, and shows or hides it elsewhere.
$('menu').onclick = () => {
  if (narrow.matches) document.body.classList.toggle('drawer');
  else { layout.noside = !layout.noside; saveLayout(); }
  applyLayout();
};
narrow.addEventListener('change', applyLayout);
$('wide').onchange = () => { layout.wide = $('wide').checked; applyLayout(); saveLayout(); };
$('follow').onchange = () => { layout.nofollow = !$('follow').checked; applyLayout(); saveLayout(); followCursor(); };
$('swap').onchange = () => { layout.swap = $('swap').checked; applyLayout(); saveLayout(); };
$('ext').onchange = () => { layout.ext = $('ext').checked; applyLayout(); saveLayout(); renderTree(); renderCrumbs(); setTitle(); };
$('edopen').onchange = () => { layout.edopen = $('edopen').checked; saveLayout(); if (layout.edopen && !editing) setEditing(true, true); };
$('layoutReset').onclick = () => { layout = {}; applyLayout(); saveLayout(); renderTree(); renderCrumbs(); setTitle(); };
applyLayout();

/* ---------- Settings ---------- */

// Settings menu: a popover, or a plain toggled panel where popovers are not supported.
function placeSettings() {
  const r = $('gear').getBoundingClientRect(), s = $('settings').style;
  s.top = r.bottom + 6 + 'px'; s.right = Math.max(8, innerWidth - r.right) + 'px';
}
if ('popover' in HTMLElement.prototype) {
  $('settings').addEventListener('beforetoggle', e => { if (e.newState === 'open') placeSettings(); });
} else {
  $('settings').removeAttribute('popover');
  $('gear').onclick = e => { e.stopPropagation(); placeSettings(); $('settings').classList.toggle('open'); };
  document.addEventListener('click', e => { if (!$('settings').contains(e.target)) $('settings').classList.remove('open'); });
}
window.addEventListener('resize', placeSettings);

// Open menu in the top bar: the same choices as the welcome screen, under the button.
function placeOpenMenu() {
  const r = $('open').getBoundingClientRect(), s = $('openMenu').style;
  s.top = r.bottom + 6 + 'px'; s.left = Math.max(8, r.left) + 'px';
}
function closeOpenMenu() { $('openMenu').hidePopover?.(); $('openMenu').classList.remove('open'); }
if ('popover' in HTMLElement.prototype) {
  $('openMenu').addEventListener('beforetoggle', e => { if (e.newState === 'open') placeOpenMenu(); });
  $('openMenu').addEventListener('toggle', e => { if (e.newState === 'open') $('mOpen').focus(); });
} else {
  $('openMenu').removeAttribute('popover');
  $('open').onclick = e => { e.stopPropagation(); placeOpenMenu(); $('openMenu').classList.toggle('open'); };
  document.addEventListener('click', e => { if (!$('openMenu').contains(e.target)) closeOpenMenu(); });
}
window.addEventListener('resize', () => { if ($('openMenu').matches(':popover-open, .open')) placeOpenMenu(); });
$('openMenu').addEventListener('keydown', e => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...$('openMenu').querySelectorAll('button:not([hidden])')];
  const i = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
  items[(i + items.length) % items.length].focus();
});
for (const [id, src] of [['mOpen', 'open2'], ['mReopen', 'reopen'], ['mZip', 'openZip'], ['mBlank', 'blank']])
  $(id).addEventListener('click', () => { closeOpenMenu(); $(src).click(); });

// Theme: follows the system until a choice is made here. The button offers the other theme.
const darkSystem = matchMedia('(prefers-color-scheme: dark)');
function setTheme(theme) {
  const was = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  $('theme').querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
  $('theme').lastChild.textContent = dark ? t('Light theme') : t('Dark theme');
  if (was !== theme && $('page').querySelector('.mermaid, .mermaid-ph, .drawio')) render(); // diagrams follow the theme
}
$('theme').onclick = () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(theme);
  savedTheme = theme;
  try { localStorage.setItem('html_md.theme', theme); } catch { /* not remembered */ }
};
darkSystem.addEventListener('change', () => { if (!savedTheme) setTheme(darkSystem.matches ? 'dark' : 'light'); });

/* ---------- Help ---------- */

const HELP = [
  ['', 'Links between pages'],
  ['[[Page name]]', 'Link to a page, found by its name anywhere in the wiki'],
  ['[[folder/page.md|Label]]', 'Link with a path and a label'],
  ['[[Page#Heading]]', 'Link to a heading of a page'],
  ['[Label](other/page.md)', 'Standard Markdown link, relative to the current page'],
  ['', 'Including a page as a section'],
  ['![[page.md]]', 'Shows the whole page here, alone on its line'],
  ['![[page.md#Heading]]', 'Shows only this heading and its content'],
  ['![[page.md|Title]]', 'Replaces the title of the included page'],
  ['![[image.png]]', 'Shows an image of the wiki'],
  ['', 'Formatting'],
  ['**bold**  *italic*  ~~struck~~', 'Text styles'],
  ['==highlight==  H~2~O  X^2^', 'Highlight, subscript, superscript'],
  [':smile:  :+1:', 'Emoji'],
  ['[text]{red}  [text]{#0a7}', 'Coloured text: red, orange, yellow, green, blue, purple, gray, or #hex'],
  ['# Title\n## Subtitle', 'Headings'],
  ['## Title {#custom-id}', 'Heading with a custom id'],
  ['- item\n1. item\n- [ ] task', 'Lists and task lists'],
  ['| a | b |\n|---|---|\n| 1 | 2 |', 'Tables'],
  ['Term\n: Definition', 'Definition list'],
  ['```js\ncode\n```', 'Code with syntax colouring'],
  ['```mermaid\ngraph LR; A-->B\n```', 'Mermaid diagram'],
  ['$E=mc^2$   $$\\sum x$$', 'Maths (KaTeX)'],
  ['Text[^1]\n[^1]: Note', 'Footnotes'],
  ['', 'Shortcuts'],
  ['Ctrl+E', 'Edit / view'],
  ['Ctrl+S', 'Save'],
  ['Ctrl+K', 'Search'],
  ['Ctrl+B  Ctrl+I', 'Bold, italic'],
  ['', 'Editor (as in VS Code)'],
  ['Alt+Click\nCtrl+Alt+↑ ↓', 'Add a cursor'],
  ['Shift+Alt+drag', 'Select a column'],
  ['Ctrl+D', 'Add the next occurrence to the selection'],
  ['Ctrl+Shift+L', 'Select every occurrence'],
  ['Shift+Alt+I', 'A cursor at the end of each selected line'],
  ['Ctrl+U  Esc', 'Undo the last cursor change, keep one cursor'],
  ['Ctrl+L', 'Select the line'],
  ['Alt+↑ ↓', 'Move the line'],
  ['Shift+Alt+↑ ↓', 'Copy the line'],
  ['Ctrl+Shift+K', 'Delete the line'],
  ['Ctrl+X  Ctrl+C', 'Cut or copy the line, without a selection'],
  ['Ctrl+Enter\nCtrl+Shift+Enter', 'New line below / above'],
  ['Ctrl+]  Ctrl+[', 'Indent / outdent'],
  ['Ctrl+/', 'Comment (HTML)'],
  ['Ctrl+F  F3  Ctrl+H', 'Find, next match, replace'],
  ['Ctrl+G', 'Go to line'],
  ['Ctrl+Shift+[  ]', 'Fold / unfold'],
  ['Ctrl+P', 'Search'],
];
function renderHelp() {
  $('helpTable').replaceChildren(...HELP.map(([code, text]) => code
    ? el('tr', {}, el('td', {}, code), el('td', {}, t(text)))
    : el('tr', { className: 'sec' }, el('td', { colSpan: 2 }, t(text)))));
}
$('help').onclick = () => $('helpDlg').showModal();
$('helpClose').onclick = () => $('helpDlg').close();
$('helpDlg').addEventListener('click', e => { if (e.target === $('helpDlg')) $('helpDlg').close(); });

/* ---------- Language ---------- */

function setLang(code) {
  uiLang = code;
  translatePage();
  setTheme(document.documentElement.dataset.theme); // its label is set here, not in index.html
  translateEditor();
  setEditing(editing, true);
  renderHelp();
  fillDiagramKinds();
  updateBar();
  showReopen().catch(() => {});
  if (wiki) { render(); renderTree(); }
}
collectTexts();
$('lang').append(...Object.entries(LANGS).map(([code, name]) => new Option(name, code, false, code === uiLang)));
$('lang').onchange = () => {
  setLang($('lang').value);
  try { localStorage.setItem('html_md.lang', uiLang); } catch { /* not remembered */ }
};
$('roNote').hidden = !!window.showDirectoryPicker;
window.addEventListener('hashchange', onHash);
setLang(uiLang);
render();
startup().catch(fail);
async function startup() {
  const url = new URLSearchParams(location.search).get('wiki');
  if (url) return loadUrl(url);
  if (keeping && await restoreKept()) return;
  await autoReopen();
}
