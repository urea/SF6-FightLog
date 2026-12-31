#Requires -Version 5.1
# Python.org embeddable x64 archive and binary wheels published on PyPI.
# The wheels contain their runtime packages and upstream license files.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root 'tools'
$cache = Join-Path $tools 'cache'
$target = Join-Path $tools 'python'
$packages = [ordered]@{
    'https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip' =
        '52B9775FE08EB7344068FB2EA161482CD78FDCCBBE921603271CD60AAAEC5964'
    'https://files.pythonhosted.org/packages/df/ac/46de6dda46478f7942f839e094970be2d4a861e005c4b3bf07c92e291a09/numpy-2.4.6-cp314-cp314-win_amd64.whl' =
        'B507F5C4C1D508876D1819B6BF9A49D365B96320B5D4993426B33A23CA4B8261'
    'https://files.pythonhosted.org/packages/4a/90/b338326131ccb2aaa3c2c85d00f41822c0050139a4bfe723cfd95455bd2d/opencv_python_headless-4.13.0.92-cp37-abi3-win_amd64.whl' =
        '77A82FE35DDCEC0F62C15F2BA8A12ECC2ED4207C17B0902C7A3151AE29F37FB6'
}
$installedHash = '71528F523338A2562EA772C7D55A5220C4A151AA36BEFD66FE60BF2F60699EFE'

function Test-PythonPath([string]$file, [bool]$directory) {
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    $item = Get-Item -Force -LiteralPath $file
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $directory) {
        throw "Python の準備先が通常のファイルまたはフォルダではありません。 $file"
    }
    return $true
}

function Get-PythonFileHash([string]$path) {
    $stream = [IO.File]::OpenRead($path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $sha.Dispose(); $stream.Dispose() }
}

function Get-PythonArchive([string]$url, [string]$hash) {
    $name = [IO.Path]::GetFileName($url)
    $file = Join-Path $cache $name
    $cached = Test-PythonPath $file $false
    if ($cached -and (Get-PythonFileHash $file) -eq $hash) { return $file }
    $part = Join-Path $cache "python-$([guid]::NewGuid()).part"
    Write-Host "ダウンロード中  $name"
    try {
        & "$env:SystemRoot\System32\curl.exe" --disable --fail --location --silent --show-error --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 20 --max-time 600 --output $part $url
        if ($LASTEXITCODE -ne 0) { throw "配布元に接続できません。ネットワークを確認して再実行してください。 $url" }
        if ((Get-PythonFileHash $part) -ne $hash) {
            throw "配布元の SHA256 と一致しないため展開を中止しました。 $name"
        }
        if ($cached) { [IO.File]::Move($file, "$file.$([guid]::NewGuid()).invalid") }
        [IO.File]::Move($part, $file)
        return $file
    } finally {
        if ([IO.File]::Exists($part)) { [IO.File]::Delete($part) }
    }
}

# Verify the extracted tree independently of user-writable cache/marker files.
function Get-PythonDigest([string]$dir) {
    $stack = New-Object 'System.Collections.Generic.Stack[string]'
    $stack.Push($dir)
    $lines = New-Object 'System.Collections.Generic.List[string]'
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        while ($stack.Count) {
            foreach ($item in ([IO.DirectoryInfo]$stack.Pop()).EnumerateFileSystemInfos()) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Python 内にリンクがあります。 $($item.FullName)" }
                if ($item.Attributes -band [IO.FileAttributes]::Directory) {
                    if ($item.Name -ne '__pycache__') { $stack.Push($item.FullName) }
                    continue
                }
                $stream = $item.OpenRead()
                try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)) }
                finally { $stream.Dispose() }
                $lines.Add($item.FullName.Substring($dir.Length) + ' ' + $hash)
            }
        }
        $lines.Sort([StringComparer]::Ordinal)
        $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n"))
        return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    } finally { $sha.Dispose() }
}

foreach ($dir in @($tools, $cache)) {
    if (-not (Test-PythonPath $dir $true)) { [void][IO.Directory]::CreateDirectory($dir) }
}
$replacing = Test-PythonPath $target $true
if ($replacing -and (Get-PythonDigest $target) -eq $installedHash) {
    Write-Host 'Python 3.14.11、NumPy 2.4.6、OpenCV 4.13.0 は準備済みです。'
    return
}

$files = foreach ($url in $packages.Keys) { Get-PythonArchive $url $packages[$url] }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stage = Join-Path $tools "python.new-$([guid]::NewGuid())"
$previous = Join-Path $tools "python.previous-$([guid]::NewGuid())"
Write-Host '映像解析用の Python、NumPy、OpenCV を展開しています。'
if (Test-Path -LiteralPath $stage) { throw 'Python の展開先が既に存在します。再実行してください。' }
try {
    [IO.Compression.ZipFile]::ExtractToDirectory($files[0], $stage)
    $site = Join-Path $stage 'packages'
    foreach ($file in $files[1..2]) {
        [IO.Compression.ZipFile]::ExtractToDirectory($file, $site)
    }
    # Resolve imports from this private runtime and the sibling FightLog scripts only.
    [IO.File]::WriteAllLines((Join-Path $stage 'python314._pth'), [string[]]@('python314.zip', '.', 'packages', '..\..\scripts'), [Text.Encoding]::ASCII)
    if ((Get-PythonDigest $stage) -ne $installedHash) { throw 'Python の展開後の照合に失敗しました。' }
    & (Join-Path $stage 'python.exe') -B -X utf8 -c 'import cv2,numpy as np; cv2.split(np.zeros((4,4,3),dtype=np.float32))'
    if ($LASTEXITCODE -ne 0) { throw 'Python の動作確認に失敗しました。Windows x64 の Visual C++ ランタイムを確認してください。' }
    if ($replacing) { [IO.Directory]::Move($target, $previous) }
    try { [IO.Directory]::Move($stage, $target) }
    catch {
        if ($replacing -and -not (Test-Path -LiteralPath $target)) { [IO.Directory]::Move($previous, $target) }
        throw
    }
} finally {
    # Clean up only this invocation's private staging directory. Leave backups alone.
    if ((Test-PythonPath $stage $true) -and ([IO.Directory]::GetParent($stage).FullName -eq $tools)) {
        [IO.Directory]::Delete($stage, $true)
    }
}
if ($replacing) { Write-Host "以前の Python フォルダを退避しました。 $previous" }
Write-Host 'Python 3.14.11、NumPy 2.4.6、OpenCV 4.13.0 を準備しました。'
