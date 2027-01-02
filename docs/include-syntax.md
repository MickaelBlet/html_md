# Including a page in another page

A page can show another page as one of its sections, without a link to click. The syntax is the transclusion syntax of [Obsidian](https://obsidian.md/), so the same files work in both tools.

```markdown
![[path/to/page.md]]
```

## Forms

| Syntax | Result |
| --- | --- |
| `![[page.md]]` | The whole page. |
| `![[page]]` | Same: `.md` is optional. |
| `![[page.md#Some heading]]` | Only that heading and its content, up to the next heading of the same or a higher level. |
| `![[page.md#my-id]]` | The section of the heading written `## Title {#my-id}`. |
| `![[#Some heading]]` | A section of the current page. |
| `![[page.md\|Custom title]]` | The whole page, with its first heading replaced by this title (added if the page has none). |
| `![[page.md#Some heading\|Custom title]]` | Both. |
| `![[image.png]]`, `![[image.png\|200]]` | An image of the wiki, optionally with a width in pixels. |
| `![[schema.drawio]]`, `![[schema.drawio#Page]]`, `![[schema.drawio\|400]]` | A draw.io diagram of the wiki: its first page, one page (name or number), or fitted to a width in pixels. |

## Rules

- **On its own line.** `![[…]]` alone on its line (up to 3 leading spaces) is an include. Inside a line of text it is a normal wiki link (an image for image files).
- **Finding the page**, as for `[[wiki links]]`:
  1. relative to the folder of the page that contains the include;
  2. from the root of the wiki (a leading `/` forces this);
  3. by name anywhere in the wiki; case, spaces, `-` and `_` are ignored, so `![[Getting started]]` finds `guide/getting-started.md`. When several pages have that name, the one with the shortest path wins.
- **Relative paths inside the included page** (links, images, further includes) are resolved from the included page's own folder, so a page renders the same wherever it is included.
- **Heading levels** are shifted so that the included page fits under the heading that precedes the include: its highest heading becomes one level below. `## Section` followed by `![[page.md]]` turns the `# Title` of page.md into `### Title`. Before any heading, levels are kept. Levels stop at 6.
- **Nesting**: included pages can include pages, up to 8 levels.
- **Loops** (A includes B, which includes A) are stopped and shown as an error box, as are missing pages and missing sections.
- **Backlinks**: a page that includes another one is listed in its *Linked from* box.

## In other tools

| Tool | What `![[page.md]]` shows |
| --- | --- |
| This wiki, Obsidian | The included page. |
| GitHub, GitLab, VS Code preview | The text `![[page.md]]` as is. |

To keep a readable fallback elsewhere, add a normal link next to the include:

```markdown
![[guide/install.md]]
<!-- Elsewhere: see [the installation guide](guide/install.md). -->
```
