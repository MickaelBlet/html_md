@echo off
rem Opens a wiki folder or .zip file in the browser: serves it and index.html
rem on localhost only, then opens index.html?wiki=... Stop with Ctrl+C.
rem Usage: scripts\open.bat <folder|file.zip> [index.html]   (or drop the folder on open.bat)
rem By default, index.html is the one next to this script, or in its parent folder.
rem The work is done by the PowerShell code below the marker (built into Windows).
set "OPEN_BAT=%~f0"
set "OPEN_TARGET=%~f1"
set "OPEN_PAGE=%~f2"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = [IO.File]::ReadAllText($env:OPEN_BAT); & ([ScriptBlock]::Create($s.Substring($s.IndexOf('#PS' + 'CODE'))))"
exit /b %errorlevel%

#PSCODE
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $env:OPEN_BAT
if (-not $env:OPEN_TARGET) { 'Usage: open.bat <folder|file.zip> [index.html]'; exit 1 }
$target = [IO.Path]::GetFullPath($env:OPEN_TARGET).TrimEnd('\')
if (-not (Test-Path -LiteralPath $target)) { "Not found: $target"; exit 1 }
$page = $env:OPEN_PAGE
if (-not $page) {
    $page = @((Join-Path $here 'index.html'), (Join-Path (Split-Path -Parent $here) 'index.html')) |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $page -or -not (Test-Path -LiteralPath $page -PathType Leaf)) { 'index.html not found: give its path as the second argument.'; exit 1 }
$isZip = Test-Path -LiteralPath $target -PathType Leaf
$name = Split-Path -Leaf $target
$prefix = '/' + $name + $(if ($isZip) { '' } else { '/' })
$types = @{ '.html' = 'text/html; charset=utf-8'; '.md' = 'text/markdown; charset=utf-8'; '.txt' = 'text/plain; charset=utf-8'
    '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'; '.gif' = 'image/gif'
    '.webp' = 'image/webp'; '.pdf' = 'application/pdf'; '.zip' = 'application/zip' }
$utf8 = New-Object System.Text.UTF8Encoding $false

function Send($res, $code, $type, [byte[]]$body) {
    $res.StatusCode = $code
    $res.Headers['Cache-Control'] = 'no-store'
    if ($type) { $res.ContentType = $type }
    $res.ContentLength64 = $body.Length
    $res.OutputStream.Write($body, 0, $body.Length)
    $res.Close()
}
function SendFile($res, $path) {
    $type = $types[[IO.Path]::GetExtension($path).ToLower()]
    if (-not $type) { $type = 'application/octet-stream' }
    Send $res 200 $type ([IO.File]::ReadAllBytes($path))
}
# A folder listing like python's http.server: the page finds the files through its links.
function SendList($res, $dir) {
    $links = Get-ChildItem -LiteralPath $dir -Force | ForEach-Object {
        $href = [Uri]::EscapeDataString($_.Name) + $(if ($_.PSIsContainer) { '/' } else { '' })
        '<li><a href="' + $href + '">' + [Net.WebUtility]::HtmlEncode($_.Name) + '</a></li>'
    }
    Send $res 200 'text/html; charset=utf-8' $utf8.GetBytes('<!DOCTYPE html><ul>' + ($links -join '') + '</ul>')
}
function Handle($ctx) {
    $res = $ctx.Response
    $p = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath)
    if ($p -eq '/index.html') { SendFile $res $page; return }
    if ($isZip) { if ($p -eq $prefix) { SendFile $res $target } else { Send $res 404 $null @() }; return }
    if ($p -eq $prefix.TrimEnd('/')) { $res.Redirect($ctx.Request.Url.AbsolutePath + '/'); $res.Close(); return }
    if (-not $p.StartsWith($prefix)) { Send $res 404 $null @(); return }
    $full = [IO.Path]::GetFullPath((Join-Path $target ($p.Substring($prefix.Length) -replace '/', '\')))
    if ($full -ne $target -and -not $full.StartsWith($target + '\')) { Send $res 404 $null @(); return }
    if (Test-Path -LiteralPath $full -PathType Container) {
        if (-not $p.EndsWith('/')) { $res.Redirect($ctx.Request.Url.AbsolutePath + '/'); $res.Close(); return }
        SendList $res $full
    } elseif (Test-Path -LiteralPath $full -PathType Leaf) { SendFile $res $full }
    else { Send $res 404 $null @() }
}

$tcp = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback), 0
$tcp.Start(); $port = $tcp.LocalEndpoint.Port; $tcp.Stop()
$http = New-Object Net.HttpListener
$http.Prefixes.Add("http://localhost:$port/")
$http.Start()
$url = "http://localhost:$port/index.html?wiki=" + [Uri]::EscapeDataString('/' + [Uri]::EscapeDataString($name) + $(if ($isZip) { '' } else { '/' }))
"Serving $target"
"at $url"
'Press Ctrl+C to stop.'
Start-Process $url
try {
    while ($http.IsListening) {
        $task = $http.GetContextAsync()
        while (-not $task.Wait(500)) { }
        $ctx = $task.Result
        try { Handle $ctx } catch { try { $ctx.Response.Abort() } catch { } }
    }
} finally { $http.Stop() }
