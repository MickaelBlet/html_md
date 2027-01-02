#!/bin/sh
# Downloads the pinned third-party libraries into src/vendor/.
# Run once after changing a version below; the results are committed.
# KaTeX fonts are inlined as data: URIs (woff2 only) so the page stays self-contained.
set -eu

MARKED=18.4.5
FOOTNOTE=1.4.0
GEMOJI=8.1.0
DOMPURIFY=3.5.2
HLJS=11.13.0
MERMAID=13.0.0
KATEX=0.19.5
CODEMIRROR=5.65.21
DRAWIO=33.0.9

root=$(cd "$(dirname "$0")/.." && pwd)
out="${root}/src/vendor"
tmp=$(mktemp -d)
trap 'rm -rf "${tmp}"' EXIT

fetch() { # package version
    dir="${tmp}/$(echo "$1" | tr '/@' '__')"
    mkdir -p "${dir}"
    curl -fsSL "https://registry.npmjs.org/$1/-/$(basename "$1")-$2.tgz" | tar xz -C "${dir}"
    echo "${dir}/package"
}

# with_licence name version licence-file source destination
with_licence() {
    { printf '/*! %s %s\n' "$1" "$2"; sed 's#\*/#* /#g' "$3"; printf '*/\n'; cat "$4"; } > "$5"
}

p=$(fetch marked "${MARKED}")
with_licence marked "${MARKED}" "$p/LICENSE" "$p/lib/marked.umd.js" "${out}/marked.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/marked.min.js"

p=$(fetch marked-footnote "${FOOTNOTE}")
# The package ships no LICENSE file; package.json declares MIT.
{ printf '/*! marked-footnote %s | (c) Beni Arisandi | MIT License | https://github.com/bent10/marked-extensions */\n' "${FOOTNOTE}"; cat "$p/dist/index.umd.js"; } > "${out}/marked-footnote.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/marked-footnote.min.js"

# gemoji: the GitHub emoji shortcodes, as a global map EMOJI { name: emoji } (every alias of each emoji).
p=$(fetch gemoji "${GEMOJI}")
{ printf '/*! gemoji %s\n' "${GEMOJI}"; sed 's#\*/#* /#g' "$p/license"; printf '*/\n'
  awk '
    /^    emoji: / { e = $0; sub(/^    emoji: \047/, "", e); sub(/\047,$/, "", e) }
    /^    names: \[/ { n = $0; sub(/^    names: \[/, "", n); sub(/\],$/, "", n); k = split(n, a, /, */)
      for (i = 1; i <= k; i++) { gsub(/\047/, "", a[i]); printf "%s\"%s\":\"%s\"", (c++ ? "," : ""), a[i], e } }
    BEGIN { printf "var EMOJI = {" } END { print "};" }' "$p/index.js"; } > "${out}/emoji.js"

p=$(fetch dompurify "${DOMPURIFY}")
cp "$p/dist/purify.min.js" "${out}/purify.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/purify.min.js"

p=$(fetch @highlightjs/cdn-assets "${HLJS}")
with_licence highlight.js "${HLJS}" "$p/LICENSE" "$p/highlight.min.js" "${out}/highlight.min.js"

p=$(fetch mermaid "${MERMAID}")
with_licence mermaid "${MERMAID}" "$p/LICENSE" "$p/dist/mermaid.min.js" "${out}/mermaid.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/mermaid.min.js"

p=$(fetch katex "${KATEX}")
with_licence katex "${KATEX}" "$p/LICENSE" "$p/dist/katex.min.js" "${out}/katex.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/katex.min.js"
# Keep only the woff2 source of each @font-face, as a data: URI.
css=$(sed -e 's#,url(fonts/[^)]*\.woff) format("woff")##g' -e 's#,url(fonts/[^)]*\.ttf) format("truetype")##g' "$p/dist/katex.min.css")
for f in "$p"/dist/fonts/*.woff2; do
    b=$(base64 -w0 "$f")
    css=$(printf '%s' "${css}" | sed "s#url(fonts/$(basename "$f"))#url(data:font/woff2;base64,${b})#g")
done
{ printf '/*! katex %s\n' "${KATEX}"; sed 's#\*/#* /#g' "$p/LICENSE"; printf '*/\n%s\n' "${css}"; } > "${out}/katex.min.css"

# CodeMirror: core, Markdown mode and the add-ons the editor uses, in one script and one style sheet.
p=$(fetch codemirror "${CODEMIRROR}")
cat_files() { for f in "$@"; do cat "$p/$f"; printf '\n'; done; }
{ printf '/*! codemirror %s\n' "${CODEMIRROR}"; sed 's#\*/#* /#g' "$p/LICENSE"; printf '*/\n'
  cat_files lib/codemirror.js mode/xml/xml.js mode/markdown/markdown.js keymap/sublime.js \
    addon/dialog/dialog.js addon/search/searchcursor.js addon/search/search.js addon/search/jump-to-line.js \
    addon/search/match-highlighter.js addon/comment/comment.js addon/edit/closebrackets.js addon/edit/matchbrackets.js \
    addon/edit/continuelist.js addon/selection/active-line.js addon/fold/foldcode.js addon/fold/foldgutter.js \
    addon/fold/markdown-fold.js addon/hint/show-hint.js; } > "${out}/codemirror.js"
{ printf '/*! codemirror %s\n' "${CODEMIRROR}"; sed 's#\*/#* /#g' "$p/LICENSE"; printf '*/\n'
  cat_files lib/codemirror.css addon/dialog/dialog.css addon/fold/foldgutter.css addon/hint/show-hint.css; } > "${out}/codemirror.css"

# draw.io viewer: not on npm, taken from the release tag on GitHub.
d="${tmp}/drawio"
mkdir -p "${d}"
gh="https://raw.githubusercontent.com/jgraph/drawio/v${DRAWIO}"
curl -fsSL -o "${d}/LICENSE" "${gh}/LICENSE"
curl -fsSL -o "${d}/viewer.js" "${gh}/src/main/webapp/js/viewer-static.min.js"
with_licence drawio "${DRAWIO}" "${d}/LICENSE" "${d}/viewer.js" "${out}/drawio-viewer.min.js"
sed -i '/^\/\/# sourceMappingURL/d' "${out}/drawio-viewer.min.js"

ls -l "${out}"
