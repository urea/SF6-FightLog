#Requires -Version 5.1
# Local preview only. Never bundle a working installation, its caches, or its history.
$ErrorActionPreference = 'Stop'
$homeDir = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $homeDir
try {
    $info = & node.exe scripts/package.mjs
    if ($LASTEXITCODE -ne 0) { throw '配布ファイルを用意できませんでした。' }
    $info = ($info -join [Environment]::NewLine) | ConvertFrom-Json
    if ($info.folder -notmatch '^work/FightLog-[a-zA-Z0-9]{6}$') { throw '配布元のフォルダを確認してください。' }
    $root = (Resolve-Path -LiteralPath $info.folder).Path
    $release = Get-Content -LiteralPath "$root\release.json" -Raw -Encoding utf8 | ConvertFrom-Json
    $out = Join-Path $homeDir ("work\Windows-" + $info.version + '-' + $info.folder.Substring(14))
    if (Test-Path -LiteralPath $out) { throw '出力先が既にあります。' }
    [void][IO.Directory]::CreateDirectory($out)
    $zip = Join-Path $out 'FightLog.zip'
    $exe = Join-Path $out 'FightLog-Setup.exe'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($zip,'Create')
    try {
        $entries = @($release.files.psobject.Properties.Name) + 'release.json'
        if ($entries.Count -ne $info.files) { throw '配布一覧の件数が一致しません。' }
        foreach ($name in $entries) {
            $file = Join-Path $root $name
            if ($name -ne 'release.json' -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $release.files.$name) {
                throw "配布ファイルに変更があります　$name"
            }
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$file,$name)
        }
    } finally { $archive.Dispose() }
    $csc = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    & $csc /nologo /target:winexe /platform:x64 /codepage:65001 /optimize+ /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll "/resource:$zip,FightLog.zip" "/out:$exe" "$root\setup\Installer.cs"
    if ($LASTEXITCODE -ne 0) { throw 'セットアップのコンパイルに失敗しました。' }
    $sums = foreach ($file in @($zip,$exe)) {
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($file)
    }
    [IO.File]::WriteAllLines((Join-Path $out 'SHA256SUMS.txt'),[string[]]$sums,[Text.Encoding]::ASCII)
    [pscustomobject]@{version=$info.version;files=$info.files;source=$root;artifacts=$out} | ConvertTo-Json
} finally { Pop-Location }
