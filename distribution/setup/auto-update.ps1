#Requires -Version 5.1
# The server is not running here. Never wait for a network request before launch.
function Invoke-FightLogStagedUpdate([string]$InstallRoot,[string]$NodePath) {
    if ($env:FIGHTLOG_VERIFY_PORT -or !$env:SystemRoot) { return }
    $state = Join-Path $InstallRoot 'runtime\updates.json'
    if (![IO.File]::Exists($state)) { return }
    try {
        $settings = [IO.File]::ReadAllText($state) | ConvertFrom-Json
        if (!$settings.enabled -or !$settings.ready -or $settings.manual) { return }
        if (Get-Process -Name StreetFighter6 -ErrorAction SilentlyContinue) { return }
        . "$PSScriptRoot\uninstall.ps1"
        Confirm-FightLogStopped $InstallRoot
        $archive = (Get-FileHash -LiteralPath "$InstallRoot\release.json" -Algorithm SHA256).Hash.ToLowerInvariant()
        $engine = Join-Path $InstallRoot ".fightlog-downloads\$archive"
        Assert-FightLogPath $engine
        $manifest = [IO.File]::ReadAllText("$InstallRoot\release.json") | ConvertFrom-Json
        foreach ($name in @('update.mjs','maintenance.mjs','releases.mjs','update-source.json')) {
            if ((Get-FileHash -LiteralPath "$engine\$name" -Algorithm SHA256).Hash -ne $manifest.files.$name) { throw '更新用の控えを確認できません。' }
        }
        Push-Location -LiteralPath $InstallRoot
        try {
            & $NodePath "$engine\maintenance.mjs" startup
            if ($LASTEXITCODE -ne 0) { throw '更新と復元から詳細を確認できます。' }
        } finally { Pop-Location }
    } catch { Write-Warning "自動更新を保留しました。 $($_.Exception.Message)" }
}
