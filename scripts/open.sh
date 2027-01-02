#!/bin/sh
# Opens a wiki folder or .zip file in the browser: serves it and index.html
# on localhost only, then opens index.html?wiki=... Stop with Ctrl+C.
# Usage: scripts/open.sh <folder|file.zip> [index.html]
# By default, index.html is the one next to this script, or in its parent folder.
set -e
if [ -z "$1" ]; then
  echo "Usage: $0 <folder|file.zip> [index.html]" >&2
  exit 1
fi
here=$(cd "$(dirname "$0")" && pwd)
page=$2
if [ -z "$page" ]; then
  for p in "$here/index.html" "$here/../index.html"; do
    if [ -f "$p" ]; then page=$p; break; fi
  done
fi
if [ ! -f "$page" ]; then echo "index.html not found: give its path as the second argument." >&2; exit 1; fi
if [ ! -e "$1" ]; then echo "Not found: $1" >&2; exit 1; fi
exec python3 - "$1" "$page" <<'EOF'
import http.server, os, sys, urllib.parse, webbrowser

target = os.path.abspath(sys.argv[1]).rstrip(os.sep) or os.sep
page = os.path.abspath(sys.argv[2])
is_zip = os.path.isfile(target)
name = os.path.basename(target) or 'wiki'
prefix = '/' + name + ('' if is_zip else '/')


class Handler(http.server.SimpleHTTPRequestHandler):
    # Only two things are served: /index.html and the wiki (/<name>.zip or /<name>/...).
    def translate_path(self, path):
        p = urllib.parse.unquote(urllib.parse.urlsplit(path).path)
        if p == '/index.html':
            return page
        if is_zip:
            return target if p == prefix else ''
        if p == prefix[:-1]:
            return target  # redirected to the trailing slash
        if p.startswith(prefix):
            return super().translate_path('/' + urllib.parse.quote(p[len(prefix):]))
        return ''

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), lambda *a: Handler(*a, directory=target if not is_zip else os.path.dirname(target)))
wiki = urllib.parse.quote(prefix)
url = f'http://127.0.0.1:{server.server_address[1]}/index.html?wiki={urllib.parse.quote(wiki, safe="")}'
print(f'Serving {target}\nat {url}\nPress Ctrl+C to stop.', flush=True)
try:
    webbrowser.open(url)
except Exception:
    pass
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
EOF
