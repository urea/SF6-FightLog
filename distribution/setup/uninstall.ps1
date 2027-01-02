#Requires -Version 5.1
# This script also works when the copy of Node.js in tools is missing.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\integration.ps1"

function Assert-FightLogPath([string]$Path) {
    $dir = [IO.DirectoryInfo]::new($Path)
    while ($dir) {
        if ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "リンクを含むフォルダを処理できません。 $dir" }
        $dir = $dir.Parent
    }
}

function Measure-FightLogFolder([string]$Folder) {
    [long]$bytes = 0
    $tree = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $tree.Push([IO.DirectoryInfo]::new($Folder))
    while ($tree.Count) {
        $dir = $tree.Pop()
        if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "リンクは移動できません。 $dir" }
        foreach ($entry in $dir.EnumerateFileSystemInfos()) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "リンクは移動できません。 $entry" }
            if ($entry -is [IO.DirectoryInfo]) { $tree.Push($entry) }
            else { $bytes += $entry.Length }
        }
    }
    return $bytes
}

function Confirm-FightLogStopped([string]$Root) {
    if ([IO.File]::Exists("$Root\.fightlog-pending.json")) { throw '先に Update.cmd で中断した更新を復元してください。' }
    foreach ($name in @('server.pid','setup.pid')) {
        $file = Join-Path $Root "runtime\$name"
        if ([IO.File]::Exists($file)) {
            $number = [IO.File]::ReadAllText($file).Trim()
            if ($number -notmatch '^[1-9]\d*$' -or (Get-Process -Id ([int]$number) -ErrorAction SilentlyContinue)) {
                throw '録画の保存後に、通知領域からFightLogを終了し、設定や移行の完了を待ってください。'
            }
        }
    }
    foreach ($p in (Get-Process -Name obs64,node,ffmpeg,ffprobe,python -ErrorAction SilentlyContinue)) {
        # A process may exit between reads of the Path property.
        $processPath = $p.Path
        if ($processPath -and $processPath.StartsWith($Root+'\',[StringComparison]::OrdinalIgnoreCase)) {
            throw 'FightLogの専用OBSまたは動画処理が動作中です。終了後にやり直してください。'
        }
    }
}

function Get-FightLogFiles([string]$Root) {
    Assert-FightLogPath $Root
    Assert-FightLogPath "$Root\runtime"
    if ($Root -notmatch '^[a-z]:\\[^:]+$' -or (Get-Item -Force -LiteralPath "$Root\.fightlog-preserved" -ErrorAction SilentlyContinue)) { throw '削除対象のフォルダを確認してください。' }
    $manifest = "$Root\release.json"
    if ([IO.File]::GetAttributes($manifest) -band [IO.FileAttributes]::ReparsePoint) { throw '配布一覧がリンクです。' }
    $release = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
    if ($release.format -ne 1 -or !$release.files.'server.mjs' -or !$release.files.'setup/uninstall.ps1' -or !$release.files.'start.cmd') { throw 'FightLogの配布版を確認できません。' }
    foreach ($entry in $release.files.psobject.Properties) {
        $name = $entry.Name
        if ($name -notmatch '^(?:(?:lib|web|scripts|setup|reference)/[\p{L}0-9_/ .()-]+|[\w-]+\.(?:md|txt|mjs|cmd)|package\.json|update-source\.json|LICENSE|\.gitignore)$' -or
            ($name -match '(^|/)[ .]|[ .](/|$)|//' -and $name -ne '.gitignore') -or $entry.Value -notmatch '^[a-f0-9]{64}$') {
            throw "配布一覧に想定外の項目があります。 $name"
        }
        $file = [IO.Path]::GetFullPath((Join-Path $Root $name))
        if (!$file.StartsWith($Root+'\',[StringComparison]::OrdinalIgnoreCase)) { throw '保存先の外部は操作できません。' }
        Assert-FightLogPath ([IO.Path]::GetDirectoryName($file))
        if (![IO.File]::Exists($file)) { continue }
        if ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) { throw "リンクを確認してください。 $name" }
        $hash = [Security.Cryptography.SHA256]::Create()
        $content = [IO.File]::OpenRead($file)
        try { $modified = [BitConverter]::ToString($hash.ComputeHash($content)).Replace('-','') -ne $entry.Value }
        finally { $content.Dispose(); $hash.Dispose() }
        [pscustomobject]@{Name=$name;File=$file;Modified=$modified}
    }
    if ([IO.File]::Exists("$Root\.fightlog-previous.json")) {
        if ([IO.File]::GetAttributes("$Root\.fightlog-previous.json") -band [IO.FileAttributes]::ReparsePoint) { throw '更新履歴がリンクです。' }
        [pscustomobject]@{Name='.fightlog-previous.json';File="$Root\.fightlog-previous.json";Modified=$false}
    }
    [pscustomobject]@{Name='release.json';File=$manifest;Modified=$false}
}

# Stage only known app files. Unknown files stay in place and edits are kept separately.
function Move-FightLogFiles([string]$Root,[string]$Stage,[string]$Edits,[array]$Files,[array]$Directories) {
    $moved = [Collections.Generic.Stack[object]]::new()
    try {
        foreach ($item in $Files) {
            $destination = if ($item.Modified) { $Edits } else { $Stage }
            $target = Join-Path $destination $item.Name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.File]::Move($item.File,$target)
            $moved.Push(@($target,$item.File))
        }
        foreach ($name in $Directories) {
            $target = Join-Path $Stage $name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.Directory]::Move((Join-Path $Root $name),$target)
            $moved.Push(@($target,(Join-Path $Root $name)))
        }
        $marker = [IO.File]::Open("$Root\.fightlog-preserved",'CreateNew','Write','None')
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes('SF6-FightLog data v1')
            $marker.Write($bytes,0,$bytes.Length)
            $marker.Flush($true)
        } catch {
            $marker.Dispose()
            [IO.File]::Delete("$Root\.fightlog-preserved")
            throw
        } finally { $marker.Dispose() }
    } catch {
        while ($moved.Count) {
            $pair = $moved.Pop()
            if ([IO.Directory]::Exists($pair[0])) { [IO.Directory]::Move($pair[0],$pair[1]) }
            else { [IO.File]::Move($pair[0],$pair[1]) }
        }
        throw
    }
}

function Uninstall-FightLog([string]$Root) {
    $files = @(Get-FightLogFiles $Root)
    Confirm-FightLogStopped $Root
    $prompt = @"
このフォルダの本体、専用OBS、専用ツールを取り除きます。改造した本体ファイルは退避します。

$Root

録画・相談記録・個人設定・書き出しを残しますか？
はい　残す（推奨）
いいえ　このフォルダ内のデータもごみ箱に移す
外部の録画保存先には触れません。
"@
    $answer = [Windows.Forms.MessageBox]::Show($prompt,'FightLog のアンインストール','YesNoCancel','Question','Button1')
    if ($answer -eq 'Cancel') { return }
    $purge = $answer -eq 'No'
    $lock = Join-Path $Root '.fightlog-update.lock'
    $stream = [IO.File]::Open($lock,'CreateNew','Write','Read')
    try {
        $bytes = [Text.Encoding]::ASCII.GetBytes([string]$PID)
        $stream.Write($bytes,0,$bytes.Length)
        $stream.Flush()
        Confirm-FightLogStopped $Root
        $files = @(Get-FightLogFiles $Root)
        $dirs = @('tools\node','tools\python','tools\ffmpeg','tools\cache','.fightlog-downloads')
        if ($purge) { $dirs += @('records','exports','personal','runtime') }
        else { $dirs += 'runtime\obs' }
        $dirs = @($dirs | Where-Object { [IO.Directory]::Exists((Join-Path $Root $_)) })
        [long]$size = 0
        foreach ($name in $dirs) {
            $folder = Join-Path $Root $name
            Assert-FightLogPath $folder
            $size += Measure-FightLogFolder $folder
        }
        if ($purge) {
            $count = 0
            if ([IO.Directory]::Exists("$Root\records")) { $count = [IO.Directory]::GetDirectories("$Root\records").Length }
            $message = @"
録画フォルダ $count 件を含む約 $([Math]::Round($size/1e9,2)) GB をごみ箱に移します。

$Root

対象　records、exports、personal、runtime の中身すべてと本体・専用ツール
外部の保存先は残ります。保存先の設定も削除されます。
"@
            if ([Windows.Forms.MessageBox]::Show($message,'このフォルダ内のデータも取り除きますか？','OKCancel','Warning','Button2') -ne 'OK') { return }
        }
        $tag = [guid]::NewGuid().ToString('N')
        $stage = Join-Path $Root "FightLog-Removed-$tag"
        $edits = Join-Path $Root "FightLog-Edits-$tag"
        if ([IO.Directory]::Exists($stage) -or [IO.Directory]::Exists($edits)) { throw '一時フォルダの作成に失敗しました。' }
        Confirm-FightLogStopped $Root
        Move-FightLogFiles $Root $stage $edits $files $dirs
        try { Set-FightLogRegistration -Root $Root -Remove }
        catch { $registrationError = $_.Exception.Message }
    } finally {
        $stream.Dispose()
        [IO.File]::Delete($lock)
    }
    # The existing IFileOperation helper refuses permanent deletion. Keep the
    # staged files intact on volumes where the Recycle Bin cannot be used.
    $helper = Join-Path $stage 'lib\recycle.ps1'
    if ([IO.File]::Exists($helper)) {
        $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($stage) -Compress)))
        & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $helper -Payload $payload
    }
    $message = "FightLogを取り除きました。`r`n$Root"
    if (!$purge) { $message += "`r`nデータを残しました。再導入時は同じ保存先を選んでください。" }
    if ([IO.Directory]::Exists($edits)) { $message += "`r`n変更したファイルの退避先　$edits" }
    if ([IO.Directory]::Exists($stage)) { $message += "`r`nごみ箱へ移動できなかったファイルの退避先　$stage" }
    if ($registrationError) { $message += "`r`nWindowsへの登録の一部が残っています。 $registrationError" }
    [void][Windows.Forms.MessageBox]::Show($message,'FightLog')
}

if ($MyInvocation.InvocationName -ne '.') {
    Add-Type -AssemblyName System.Windows.Forms
    try { Uninstall-FightLog (Split-Path -Parent $PSScriptRoot) }
    catch {
        [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'FightLogを取り除けませんでした','OK','Warning')
        exit 1
    }
}
