#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$tools = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools'
$target = Join-Path $tools 'node'
$cache = Join-Path $tools 'cache'
$package = 'node-v22.24.0-win-x64'
$file = Join-Path $cache "$package.zip"
# https://nodejs.org/dist/v22.24.0/SHASUMS256.txt
$archiveHash = '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
$nodeHash = 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825'
function Test-NodeHash([string]$path, [string]$expected) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
    if ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "リンクは使用できません　$path" }
    return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $expected
}
foreach ($dir in @($tools,$cache,$target)) {
    if (Test-Path -LiteralPath $dir) {
        if ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "リンクは使用できません　$dir" }
    }
}
if (Test-NodeHash (Join-Path $target 'node.exe') $nodeHash) {
    Write-Host 'Node.js は準備済みです。'
    return
}
[void][IO.Directory]::CreateDirectory($cache)
if (!(Test-NodeHash $file $archiveHash)) {
    $part = "$file.$([guid]::NewGuid()).part"
    Write-Host 'Node.js を公式サイトから取得しています（約34 MiB）'
    try {
        & "$env:SystemRoot\System32\curl.exe" --disable -fsSL --proto '=https' --retry 2 --connect-timeout 20 --max-time 600 -o $part "https://nodejs.org/dist/v22.24.0/$package.zip"
        if ($LASTEXITCODE -ne 0) { throw 'nodejs.org への接続を確認してください。' }
        if (!(Test-NodeHash $part $archiveHash)) { throw 'Node.js の照合に失敗しました。展開を中止します。' }
        if ([IO.File]::Exists($file)) { [IO.File]::Move($file,"$file.$([guid]::NewGuid()).invalid") }
        [IO.File]::Move($part,$file)
    } finally { if ([IO.File]::Exists($part)) { [IO.File]::Delete($part) } }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stage = Join-Path $tools "node.new-$([guid]::NewGuid())"
[void][IO.Directory]::CreateDirectory($stage)
$zip = [IO.Compression.ZipFile]::OpenRead($file)
try {
    foreach ($name in @('node.exe','LICENSE')) {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$package/$name"),(Join-Path $stage $name))
    }
} finally { $zip.Dispose() }
if (!(Test-NodeHash (Join-Path $stage 'node.exe') $nodeHash)) { throw 'node.exe の照合に失敗しました。' }
$backup = Join-Path $tools "node.previous-$([guid]::NewGuid())"
if ([IO.Directory]::Exists($target)) { [IO.Directory]::Move($target,$backup) }
try { [IO.Directory]::Move($stage,$target) }
catch {
    if ([IO.Directory]::Exists($backup) -and ![IO.Directory]::Exists($target)) { [IO.Directory]::Move($backup,$target) }
    throw
}
Write-Host 'Node.js を準備しました。'
