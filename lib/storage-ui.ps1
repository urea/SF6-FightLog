# Windows PowerShell 5.1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
if (Test-Path -LiteralPath '.\release.json') {
    $node = '.\tools\node\node.exe'
    if (!(Test-Path -LiteralPath $node)) { throw 'Setup.cmd で初回準備を行ってください。' }
} else {
    $node = (Get-Command node.exe).Source
}
$form = [Windows.Forms.Form]::new()
$form.Text = 'FightLog　録画保存先とバックアップ'
$form.Font = [Drawing.Font]::new('Yu Gothic UI',10)
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = [Drawing.Size]::new(610,348)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$label = [Windows.Forms.Label]::new()
$label.SetBounds(14,10,580,46)
$label.Text = "録画を保存し、FightLogと専用OBSを終了してから操作してください。`n元の録画は残ります。保存先の変更と復元には、録画一式の空き容量が必要です。"
$form.Controls.Add($label)
$current = [Windows.Forms.TextBox]::new()
$current.SetBounds(14,57,580,30)
$current.ReadOnly = $true
$current.Text = (& $node scripts/storage.mjs status | Out-String).Trim()
$form.Controls.Add($current)
$progress = [Windows.Forms.ProgressBar]::new()
$progress.SetBounds(14,325,580,10)
$progress.Style = 'Marquee'
$progress.Visible = $false
$form.Controls.Add($progress)
$form.add_FormClosing({ if ($progress.Visible) { $_.Cancel = $true } })
function Select-StorageFolder([string]$Description) {
    $picker = [Windows.Forms.FolderBrowserDialog]::new()
    try {
        $picker.Description = $Description
        if ($picker.ShowDialog($form) -eq 'OK') { return $picker.SelectedPath }
    } finally { $picker.Dispose() }
}
function Invoke-StorageOperation([string]$Mode,[string]$Caption) {
    $prompt = switch ($Mode) {
        'restore' { '復元する FightLog-backup-… フォルダを選んでください。' }
        'connect' { '以前に作成した FightLog-records-… フォルダを選んでください。' }
        default { '選んだ場所に新しいフォルダを作ります。' }
    }
    $folder = Select-StorageFolder $prompt
    if (!$folder) { return }
    $parameters = @('scripts/storage.mjs',$Mode,$folder)
    $info = "$Caption`n$folder"
    if ($Mode -eq 'restore') {
        $dest = Select-StorageFolder '復元先に新しい録画フォルダを作ります。'
        if (!$dest) { return }
        $parameters += $dest
        $info += "`n復元先　$dest`n既存の個人設定や書き出しは上書きしません。"
    }
    if ($Mode -ne 'backup') { $info += "`n次回起動から選択した録画だけが一覧に出ます。現在の一覧とは統合されません。" }
    if ([Windows.Forms.MessageBox]::Show($form,"$info`n実行しますか？",'FightLog','YesNo','Question','Button2') -ne 'Yes') { return }
    $progress.Visible = $true
    $form.Controls | Where-Object { $_ -is [Windows.Forms.Button] } | ForEach-Object { $_.Enabled = $false }
    $form.Text = '処理中　完了までPCを終了しないでください'
    $worker = [PowerShell]::Create()
    $title = '処理を完了できませんでした'
    try {
        [void]$worker.AddScript({
            param($root, $exe, $arguments)
            Set-Location -LiteralPath $root
            $outputText = (& $exe @arguments | Out-String).Trim()
            [PSCustomObject]@{Status=$LASTEXITCODE;Message=$outputText}
        }).AddArgument($PWD.Path).AddArgument($node).AddArgument($parameters)
        $task = $worker.BeginInvoke()
        while (!$task.IsCompleted) {
            [Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 100
        }
        $result = $worker.EndInvoke($task)[0]
        if ($worker.HadErrors) { throw $worker.Streams.Error[0] }
        $message = $result.Message
        if ($result.Status -eq 0) { $title = '完了' }
    } catch {
        $message = $_.Exception.Message
    } finally {
        $worker.Dispose()
        $progress.Visible = $false
    }
    [void][Windows.Forms.MessageBox]::Show($form,$message,$title)
    $form.Close()
}
$items = @(
    @('change','保存先を変更','録画と相談記録をコピーし、新しい保存先に切り替えます。'),
    @('backup','バックアップ','録画・相談記録・個人設定・書き出しをコピーします。'),
    @('restore','復元','バックアップから別のフォルダに復元し、切り替えます。'),
    @('connect','再接続','移動した録画フォルダを再登録します。コピーはしません。')
)
$y = 92
foreach ($item in $items) {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $item[1]
    $button.Tag = $item[0]
    $button.SetBounds(14,$y,152,46)
    $button.add_Click({ Invoke-StorageOperation $this.Tag $this.Text })
    $form.Controls.Add($button)
    $desc = [Windows.Forms.Label]::new()
    $desc.Text = $item[2]
    $desc.SetBounds(174,$y,422,46)
    $desc.TextAlign = 'MiddleLeft'
    $form.Controls.Add($desc)
    $y += 59
}
try { [void]$form.ShowDialog() } finally { $form.Dispose() }
