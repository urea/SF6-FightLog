#Requires -Version 5.1
# Windows x64 static GPLv3 build linked from https://ffmpeg.org/download.html
# https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip.sha256
# Also checked against the Gyan.FFmpeg.Essentials 9.1 WinGet manifest.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root 'tools'
$cache = Join-Path $tools 'cache'
$target = Join-Path $tools 'ffmpeg'
$build = 'ffmpeg-9.1-essentials_build'
$archive = Join-Path $cache "$build.zip"
$archiveHash = 'B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD'
$files = [ordered]@{
    'bin/ffmpeg.exe'  = 'ED8F66CB877087A96F5BBB40A2944F0E764F2AD8870D5CB647360D912E62BC07'
    'bin/ffprobe.exe' = 'DF0199F606FAA88E9AD192732A7C3987ACFB647663534C297772E17730611A08'
    'LICENSE'         = '8CEB4B9EE5ADEDDE47B31E975C1D90C73AD27B6B165A1DCD80C7C545EB65B903'
    'README.txt'      = '693A04EB542211FCEB84169B073578311C0FED751D716FF90806E0818C71E780'
}

function Test-MediaPath([string]$file, [bool]$directory) {
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    $item = Get-Item -Force -LiteralPath $file
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $directory) {
        throw "FFmpeg の準備先が通常のファイルまたはフォルダではありません。 $file"
    }
    return $true
}

function Get-MediaDigest([string]$file) {
    $stream = [IO.File]::OpenRead($file)
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
}

function Test-MediaFiles([string]$folder) {
    if (-not (Test-MediaPath $folder $true)) { return $false }
    if (-not (Test-MediaPath (Join-Path $folder 'bin') $true)) { return $false }
    foreach ($name in $files.Keys) {
        $file = Join-Path $folder $name
        if (-not (Test-MediaPath $file $false)) { return $false }
        if ((Get-MediaDigest $file) -ne $files[$name]) { return $false }
    }
    return $true
}

function Get-MediaArchive {
    $cached = Test-MediaPath $archive $false
    if ($cached -and (Get-MediaDigest $archive) -eq $archiveHash) { return }
    $part = "$archive.$([guid]::NewGuid()).part"
    $url = "https://github.com/GyanD/codexffmpeg/releases/download/9.1/$build.zip"
    Write-Host 'FFmpeg 9.1 をダウンロードしています（約114 MiB）'
    try {
        & "$env:SystemRoot\System32\curl.exe" --disable --fail --location --silent --show-error --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 20 --max-time 600 --output $part $url
        if ($LASTEXITCODE -ne 0) { throw "FFmpeg を取得できません。ネットワークを確認して再実行してください。 $url" }
        if ((Get-MediaDigest $part) -ne $archiveHash) {
            throw 'FFmpeg のダウンロード内容が配布元の SHA256 と一致しないため、展開を中止しました。'
        }
        if ($cached) { [IO.File]::Move($archive, "$archive.$([guid]::NewGuid()).invalid") }
        [IO.File]::Move($part, $archive)
    } finally {
        if ([IO.File]::Exists($part)) { [IO.File]::Delete($part) }
    }
}

foreach ($dir in @($tools, $cache)) {
    if (-not (Test-MediaPath $dir $true)) { [void][IO.Directory]::CreateDirectory($dir) }
}
if (Test-MediaFiles $target) {
    Write-Host 'FFmpeg 9.1 と ffprobe は準備済みです。'
    return
}

Get-MediaArchive
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stage = Join-Path $tools "ffmpeg.new-$([guid]::NewGuid())"
$stageBin = Join-Path $stage 'bin'
$previous = Join-Path $tools "ffmpeg.previous-$([guid]::NewGuid())"
Write-Host 'FFmpeg と ffprobe を展開しています。'
try {
    [void][IO.Directory]::CreateDirectory($stageBin)
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        # Only write the four explicitly named files, never arbitrary ZIP paths.
        foreach ($name in $files.Keys) {
            $entry = $zip.GetEntry("$build/$name")
            if (-not $entry) { throw "FFmpeg の ZIP に $name が見つかりません。" }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $stage $name))
        }
    } finally { $zip.Dispose() }
    if (-not (Test-MediaFiles $stage)) { throw 'FFmpeg の展開後の照合に失敗しました。空き容量を確認して再実行してください。' }
    $replacing = Test-MediaPath $target $true
    if ($replacing) { [IO.Directory]::Move($target, $previous) }
    try { [IO.Directory]::Move($stage, $target) }
    catch {
        if ($replacing -and -not (Test-Path -LiteralPath $target)) { [IO.Directory]::Move($previous, $target) }
        throw
    }
    if ($replacing) { Write-Host "以前の FFmpeg フォルダを退避しました。 $previous" }
    Write-Host 'FFmpeg 9.1 と ffprobe を準備しました。'
} finally {
    if ([IO.Directory]::Exists($stage)) {
        foreach ($name in $files.Keys) { [IO.File]::Delete((Join-Path $stage $name)) }
        if ([IO.Directory]::Exists($stageBin)) { [IO.Directory]::Delete($stageBin) }
        [IO.Directory]::Delete($stage)
    }
}
