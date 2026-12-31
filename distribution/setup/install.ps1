#Requires -Version 5.1
param([switch]$Launch, [switch]$ImportOnly, [switch]$NoBrowser, [switch]$NoRegister)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$runtime = Join-Path $root 'runtime'
$node = Join-Path $root 'tools\node\node.exe'
$ready = Join-Path $runtime 'setup.version'
$lock = Join-Path $runtime 'setup.pid'
$env:NODE_OPTIONS = $null
$env:NODE_PATH = $null
$env:PYTHONPATH = $null
$env:PYTHONHOME = $null
function Test-FightLogBusy([string]$item) {
    if (!(Test-Path -LiteralPath $item)) { return $false }
    $value = [IO.File]::ReadAllText($item).Trim()
    if ($value -notmatch '^[1-9][0-9]*$') { throw "プロセス情報を確認してください　$item" }
    return $null -ne (Get-Process -Id ([int]$value) -ErrorAction SilentlyContinue)
}
function Confirm-IdleUpdate {
    if ((Test-Path -LiteralPath '.fightlog-update.lock') -or (Test-Path -LiteralPath '.fightlog-pending.json')) {
        throw '更新中です。中断した場合は Update.cmd で復元してください。'
    }
}
function Install-FightLog {
    Write-Host "保存先　$root"
    Write-Host '[1/5] 実行環境'
    & "$PSScriptRoot\node.ps1"
    Write-Host '[2/5] 動画処理'
    & "$PSScriptRoot\media.ps1"
    Write-Host '[3/5] 試合の解析'
    & "$PSScriptRoot\python.ps1"
    Write-Host '[4/5] 専用OBS'
    if (!$ImportOnly) {
        & $node fightlog.mjs setup-obs
        if ($LASTEXITCODE -ne 0) { Write-Warning '録画の準備を保留しました。既存動画は取り込めます。再試行は Setup.cmd を開いてください。' }
    }
    Write-Host '[5/5] 動作確認'
    & $node fightlog.mjs doctor --report
    if ($LASTEXITCODE -ne 0) { throw '基本機能の診断に失敗しました。runtime\diagnosis.json を確認してください。' }
    [IO.File]::WriteAllText($ready,$version,[Text.Encoding]::ASCII)
    Write-Host '準備完了。次回は start.cmd から起動できます。'
}
try {
    if (![Environment]::Is64BitProcess -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Windows x64 で実行してください。' }
    if ($root.Contains(';')) { throw 'セミコロンを含まない場所を選んでください。' }
    if (!(Test-Path -LiteralPath '.\release.json' -PathType Leaf)) { throw '配布版の release.json が見つかりません。' }
    Confirm-IdleUpdate
    foreach ($dir in @('.','runtime','tools','personal','records','exports')) {
        if (Test-Path -LiteralPath $dir) {
            $item = Get-Item -Force -LiteralPath $dir
            if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "通常のフォルダを使用してください　$dir" }
        }
    }
    [void][IO.Directory]::CreateDirectory($runtime)
    if ($Launch -and !$NoBrowser -and !$ImportOnly -and [IO.File]::Exists($node) -and [IO.File]::Exists($ready) -and
        [IO.File]::ReadAllText($ready) -eq (Get-FileHash -LiteralPath '.\release.json' -Algorithm SHA256).Hash) {
        . "$PSScriptRoot\auto-update.ps1"
        Invoke-FightLogStagedUpdate $root $node
        Confirm-IdleUpdate
    }
    $version = (Get-FileHash -LiteralPath '.\release.json' -Algorithm SHA256).Hash
    $complete = (Test-Path -LiteralPath $ready -PathType Leaf) -and [IO.File]::ReadAllText($ready) -eq $version
    foreach ($bin in @($node,'tools\ffmpeg\bin\ffmpeg.exe','tools\ffmpeg\bin\ffprobe.exe','tools\python\python.exe')) {
        if (!(Test-Path -LiteralPath $bin -PathType Leaf)) { $complete = $false }
    }
    if (Test-FightLogBusy $lock) { throw '別のセットアップが進行中です。完了をお待ちください。' }
    if (!$Launch -or !$complete) {
        if (Test-Path -LiteralPath $lock) { [IO.File]::Delete($lock) }
        $stream = [IO.File]::Open($lock,'CreateNew','Write','Read')
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes([string]$PID)
            $stream.Write($bytes,0,$bytes.Length)
            $stream.Flush()
            Confirm-IdleUpdate
            if (Test-FightLogBusy (Join-Path $runtime 'server.pid')) { throw '録画の保存後に、このフォルダのFightLogを終了してください。' }
            Install-FightLog
        } finally {
            $stream.Dispose()
            [IO.File]::Delete($lock)
        }
    }
    if (![IO.Directory]::Exists((Join-Path $root ('.fightlog-downloads\'+$version.ToLowerInvariant())))) {
        & $node maintenance.mjs cache
        if ($LASTEXITCODE -ne 0) { Write-Warning '公式版の控えを作成できません。改造している場合は配布ZIPを保管してください。' }
    }
    if (!$NoRegister -and !$NoBrowser -and !$ImportOnly -and !$env:FIGHTLOG_VERIFY_PORT) {
        try {
            . "$PSScriptRoot\integration.ps1"
            $release = Get-Content -LiteralPath '.\release.json' -Raw -Encoding UTF8 | ConvertFrom-Json
            Set-FightLogRegistration -Root $root -Version $release.version
        } catch { Write-Warning "スタートメニューへの登録を確認できません。start.cmd で起動、Uninstall.cmd で削除できます。 $($_.Exception.Message)" }
    }
    if ($Launch) {
        if (!(Test-Path -LiteralPath 'runtime\obs\bin\64bit\obs64.exe')) { Write-Warning '録画を使うには、終了後に Setup.cmd で専用OBSを準備してください。' }
        if ($NoBrowser) { & $node fightlog.mjs start }
        else { & $node fightlog.mjs start --open }
        exit $LASTEXITCODE
    }
} catch {
    Write-Host "準備を中断しました。$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '通信と空き容量を確認し、Setup.cmd から再試行してください。'
    exit 1
}
exit 0
