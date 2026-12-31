param(
    [Parameter(Mandatory=$true)][ValidateSet('Run','Check','Enable','Disable')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$NodePath
)
$ErrorActionPreference = 'Stop'
# Use the modules belonging to this Windows PowerShell installation, even
# when invoked from Node started under a newer PowerShell host.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$root = Split-Path -Parent $PSScriptRoot
$node = [IO.Path]::GetFullPath($NodePath)
if ([IO.Path]::GetFileName($node) -ne 'node.exe') { throw 'Expected node.exe' }

function Show-StartFailure([string]$reason) {
    $title = 'FightLogを起動できません'
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Classes\AppUserModelId\SF6.FightLog')
        try { $key.SetValue('DisplayName','SF6 FightLog') } finally { $key.Dispose() }
        $xml = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]::new()
        $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
        $lines = $xml.GetElementsByTagName('text')
        $lines.Item(0).InnerText = $title
        $lines.Item(1).InnerText = $reason
        $toast = [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime]::new($xml)
        $notifier = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]::CreateToastNotifier('SF6.FightLog')
        $notifier.Show($toast)
    } catch {
        Add-Type -AssemblyName System.Windows.Forms,System.Drawing
        $icon = [Windows.Forms.NotifyIcon]::new()
        try {
            $icon.Icon = [Drawing.SystemIcons]::Warning
            $icon.Visible = $true
            $icon.ShowBalloonTip(8000,$title,$reason,[Windows.Forms.ToolTipIcon]::Warning)
            Start-Sleep -Seconds 9
        } finally { $icon.Dispose() }
    }
}
function Test-FightLogServer {
    try {
        $request = [Net.HttpWebRequest]::Create('http://127.0.0.1:4289/api/init')
        $request.Proxy = $null
        $request.Timeout = 1200
        $request.ReadWriteTimeout = 1200
        $request.AllowAutoRedirect = $false
        $response = $request.GetResponse()
        try {
            if ($response.StatusCode -ne 200 -or $response.ContentLength -gt 4096) { return $false }
            $reader = [IO.StreamReader]::new($response.GetResponseStream())
            try { $result = ConvertFrom-Json -InputObject $reader.ReadToEnd() } finally { $reader.Dispose() }
            if ($result.sandbox -ne $false -or $result.token -notmatch '^[a-f0-9]{48}$') { return $false }
            if (!$portable) { return !$result.desktopPid }
            $expected = [IO.File]::ReadAllText((Join-Path $root 'runtime\server.pid')).Trim()
            return [string]$result.desktopPid -eq $expected
        } finally { $response.Dispose() }
    } catch { return $false }
}

if ($Mode -eq 'Run') {
    $reason = '必要なファイルが不足しています。保存先を確認し、start.cmd から再起動してください。'
    try {
        $env:NODE_OPTIONS = $null
        $env:NODE_PATH = $null
        $env:FIGHTLOG_VERIFY_PORT = $null
        $manifest = Join-Path $root 'release.json'
        $portable = Test-Path -LiteralPath $manifest -PathType Leaf
        $command = if ($portable) { 'fightlog.mjs start' } else { 'server.mjs' }
        $required = @($node,(Join-Path $root 'server.mjs'))
        if ($portable) {
            $required += @('tools\ffmpeg\bin\ffmpeg.exe','tools\ffmpeg\bin\ffprobe.exe','tools\python\python.exe','fightlog.mjs') |
                ForEach-Object { Join-Path $root $_ }
            $version = [IO.File]::ReadAllText((Join-Path $root 'runtime\setup.version')).Trim()
            if ($version -ne (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash) {
                $reason = '更新後の準備が必要です。start.cmd から起動してください。'
                throw 'Setup required'
            }
            if ([IO.File]::Exists("$root\setup\auto-update.ps1")) {
                . "$root\setup\auto-update.ps1"
                Invoke-FightLogStagedUpdate $root $node
                $hash = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant()
                if (![IO.Directory]::Exists("$root\.fightlog-downloads\$hash")) {
                    Push-Location -LiteralPath $root
                    try { & $node maintenance.mjs cache } finally { Pop-Location }
                }
            }
        }
        foreach ($file in $required) {
            if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Missing dependency' }
        }
        $reason = '録画先ドライブの接続と4289番ポートを確認し、start.cmd から起動してください。'
        $proc = Start-Process -FilePath $node -WorkingDirectory $root -ArgumentList $command -WindowStyle Hidden -PassThru
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 500
            if (Test-FightLogServer) { return }
        } while (!$proc.HasExited -and [DateTime]::UtcNow -lt $deadline)
        throw 'No local FightLog server'
    } catch {
        Show-StartFailure $reason
        exit 1
    }
    return
}

# The only startup item we manage belongs to this copy and this Windows user.
$folder = [Environment]::GetFolderPath('Startup')
$file = Join-Path $folder 'SF6 FightLog.lnk'
$exe = Join-Path $PSHOME 'powershell.exe'
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}" -Mode Run -NodePath "{1}"' -f $PSCommandPath, $node
$shell = New-Object -ComObject WScript.Shell
$exists = Test-Path -LiteralPath $file
if ($exists -and ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link' }
$link = $shell.CreateShortcut($file)
if ($exists -and ($link.TargetPath -ne $exe -or $link.Arguments -ne $arguments -or $link.WorkingDirectory -ne $root)) {
    throw 'Another startup item already uses this name'
}
if ($Mode -eq 'Enable' -and !$exists) {
    $link.TargetPath = $exe
    $link.Arguments = $arguments
    $link.WorkingDirectory = $root
    $link.Description = 'SF6 FightLog'
    $link.WindowStyle = 7
    $link.Save()
}
if ($Mode -eq 'Disable' -and $exists) { Remove-Item -LiteralPath $file }
if (Test-Path -LiteralPath $file) { 'enabled' } else { 'disabled' }
