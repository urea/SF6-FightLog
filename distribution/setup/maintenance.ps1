#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$root = Split-Path -Parent $PSScriptRoot
# When started from the offline copy itself, always operate on its parent installation.
if ((Split-Path -Leaf (Split-Path -Parent $root)) -eq '.fightlog-downloads' -and (Split-Path -Leaf $root) -match '^[0-9a-f]{64}$') {
    $root = Split-Path -Parent (Split-Path -Parent $root)
}
Set-Location -LiteralPath $root
$node = Join-Path $root 'tools\node\node.exe'
if (![IO.File]::Exists($node)) { throw '先に Setup.cmd を実行してください。' }
$engine = $root
$manifestFile = Join-Path $root 'release.json'
if ([IO.File]::Exists($manifestFile)) {
    $hash = (Get-FileHash -LiteralPath $manifestFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $candidate = Join-Path $root ".fightlog-downloads\$hash"
    if ([IO.Directory]::Exists($candidate)) {
        $trusted = [IO.File]::ReadAllText($manifestFile) | ConvertFrom-Json
        foreach ($name in @('update.mjs','maintenance.mjs','releases.mjs','update-source.json','setup/uninstall.ps1','setup/integration.ps1')) {
            if ((Get-FileHash -LiteralPath "$candidate\$name" -Algorithm SHA256).Hash -ne $trusted.files.$name) {
                throw '復元用の控えを確認できません。別フォルダに展開した公式版を使用してください。'
            }
        }
        $engine = $candidate
    }
}
$cli = Join-Path $engine 'maintenance.mjs'
. "$engine\setup\uninstall.ps1"
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$caption = 'SF6 FightLog　更新と復元'
function Show-Notice([string]$text,[string]$icon='Information') {
    [void][Windows.Forms.MessageBox]::Show($text,$caption,'OK',$icon)
}
function Run-Manager([string[]]$Params) {
    $log = & $node $cli @Params 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw $log.Trim() }
    return $log.Trim()
}
function Select-Source {
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    try {
        $dialog.Description = '信頼できる公式版のZIPを別の場所に展開し、release.json のあるフォルダを選びます。'
        $dialog.ShowNewFolderButton = $false
        if ($dialog.ShowDialog() -eq 'OK') { return $dialog.SelectedPath }
    } finally { $dialog.Dispose() }
}
function Choose-Operation {
    $choices = [ordered]@{}
    $pending = (Test-Path -LiteralPath "$root\.fightlog-pending.json") -or (Test-Path -LiteralPath "$root\.fightlog-update.lock")
    if ($pending) {
        $details = "中断した更新があるか、別の更新を実行中です。"
        $choices['restore'] = '中断した処理を復旧'
    } else {
        $status = Run-Manager @('describe') | ConvertFrom-Json
        $details = '現在の版　'+$status.version
        if ($status.modified) { $details += '　　本体に変更または不足あり（自動更新を保留）' }
        if ($status.online) {
            if ($status.enabled) { $details += '　自動更新オン'; $choices['disable']='自動更新をオフにする' }
            else { $details += '　自動更新オフ'; $choices['enable']='自動更新をオンにする' }
            $choices['fetch'] = 'GitHubで最新版を確認して取得'
            if ($status.ready) { $choices['apply-ready'] = '取得した '+$status.ready+' を適用' }
        } else { $details += "　　GitHubからの更新は準備中です。" }
        if ($status.message) { $details += "`r`n"+$status.message }
        $choices['apply'] = '展開済みの公式版から更新'
        $choices['official'] = '本体を同じ版の公式状態に戻す'
        if ($status.online) { $choices['latest'] = '公式の最新版を再インストール' }
        $choices['reinstall'] = '展開済みの公式版を再インストール'
        if (Test-Path -LiteralPath "$root\.fightlog-previous.json") { $choices['restore'] = '更新前の版に戻す' }
        if (Test-Path -LiteralPath "$root\.fightlog-edits.json") { $choices['restore-edits'] = '退避した改造版に戻す' }
        $choices['reset-personal'] = '個人設定を退避して初期化'
        if (Test-Path -LiteralPath "$root\.fightlog-personal.json") { $choices['restore-personal'] = '退避した個人設定に戻す' }
    }
    $form = [Windows.Forms.Form]::new()
    $form.Text = $caption
    $form.Font = [Drawing.Font]::new('Yu Gothic UI',10)
    $form.StartPosition = 'CenterScreen'
    $form.AutoScaleMode = 'Dpi'
    $form.ClientSize = [Drawing.Size]::new(590,465)
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $heading = [Windows.Forms.Label]::new()
    $heading.SetBounds(16,12,556,93)
    $heading.Text = "$root`r`n$details"
    $list = [Windows.Forms.ListBox]::new()
    $list.SetBounds(18,108,552,247)
    foreach ($value in $choices.Values) { [void]$list.Items.Add($value) }
    $info = [Windows.Forms.Label]::new()
    $info.SetBounds(16,362,558,52)
    $info.Text = "本体の変更は録画の保存後、通知領域からFightLogを終了して行います。`r`n録画・相談記録・書き出しはそのまま残ります。"
    $ok = [Windows.Forms.Button]::new()
    $ok.Text = '次へ'
    $ok.SetBounds(344,418,110,34)
    $ok.Enabled = $false
    $ok.DialogResult = 'OK'
    $list.add_SelectedIndexChanged({ $ok.Enabled = $list.SelectedIndex -ge 0 })
    $close = [Windows.Forms.Button]::new()
    $close.Text = '閉じる'
    $close.SetBounds(462,418,110,34)
    $close.DialogResult = 'Cancel'
    $form.Controls.AddRange(@($heading,$info,$list,$ok,$close))
    $form.AcceptButton=$ok
    $form.CancelButton=$close
    try { if ($form.ShowDialog() -eq 'OK') { return @($choices.Keys)[$list.SelectedIndex] } }
    finally { $form.Dispose() }
}
while ($true) {
    try { $action = Choose-Operation } catch { Show-Notice $_.Exception.Message 'Warning'; exit 1 }
    if (!$action) { exit 0 }
    try {
        if ($action -in @('fetch','enable','disable')) {
            $null = Run-Manager @($action)
            continue
        }
        if ($action -ne 'restore' -or !(Test-Path -LiteralPath "$root\.fightlog-pending.json")) { Confirm-FightLogStopped $root }
        $paramsList = @($action)
        $note = switch ($action) {
            'reset-personal' { '相談プロフィール・表示用CSS・個人用スクリプトとプラグインを退避して初期状態に戻します。技資料は残します。' }
            'restore-personal' { '初期化前の個人設定を復元します。' }
            'restore-edits' { '保存していた改造版に戻して、自動更新をオフにします。' }
            'restore' { '直前の更新を取り消すか、中断した処理を復旧します。自動更新はオフになります。' }
            'apply-ready' { '署名を再確認し、取得済みの版を適用します。' }
            'apply' { '変更一覧を確認し、更新を適用します。' }
            'latest' { 'GitHubの最新正式版を取得します。現在の改造を退避し、公式の本体に置き換えます。' }
            default { '本体を公式状態に戻します。改造を退避し、個人設定はそのまま残します。' }
        }
        if ($action -in @('apply','reinstall')) {
            $source = Select-Source
            if (!$source) { continue }
            $paramsList += $source
            $note += "`r`n$source"
            if ($action -eq 'apply') {
                $preview = Run-Manager @('check',$source)
                Write-Host $preview
                $note += "`r`n"+($preview -split '\r?\n' | Select-Object -First 9 | Out-String).Trim()
                if (($preview -split '\r?\n').Count -gt 9) { $note += "`r`n全一覧はコンソールに表示しています。" }
            }
        }
        if ([Windows.Forms.MessageBox]::Show("$note`r`n`r`n対象　$root`r`n実行しますか？",$caption,'OKCancel','Question','Button2') -ne 'OK') { continue }
        $message = Run-Manager $paramsList
        if ($message) { Write-Host $message }
        Show-Notice '完了しました。起動するときはスタートメニューの SF6 FightLog または start.cmd を開いてください。'
        exit 0
    } catch { Show-Notice $_.Exception.Message 'Warning' }
}
