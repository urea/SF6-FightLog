# Windows PowerShell 5.1. The local server owns the pipe and the recording.
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

function New-FightLogIcon([string]$phase) {
    # Draw the same mark as web/mark.svg. Use an in-memory ICO so there is
    # neither an installed icon file nor an unmanaged HICON to release.
    $image = [Drawing.Bitmap]::new(40,40)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(255,88,60))
    $stream = [IO.MemoryStream]::new()
    try {
        $graphics.SmoothingMode = 'AntiAlias'
        foreach ($row in @(@(9,40,35,7,4), @(6,30,25,4,16), @(3,16,11,0,28))) {
            $a,$b,$c,$d,$y = $row
            $graphics.FillPolygon($brush,[Drawing.Point[]]@(
                [Drawing.Point]::new($a,$y), [Drawing.Point]::new($b,$y),
                [Drawing.Point]::new($c,$y+8), [Drawing.Point]::new($d,$y+8)))
        }
        if ($phase -ne 'waiting') {
            $graphics.FillEllipse([Drawing.Brushes]::Black, 15, 15, 25, 25)
            switch ($phase) {
                'recording' { $graphics.FillEllipse([Drawing.Brushes]::Red, 18, 18, 19, 19) }
                'saving' { $graphics.FillRectangle([Drawing.Brushes]::DeepSkyBlue, 20, 20, 15, 15) }
                'failed' {
                    $graphics.FillRectangle([Drawing.Brushes]::Gold, 24, 18, 7, 11)
                    $graphics.FillRectangle([Drawing.Brushes]::Gold, 24, 32, 7, 5)
                }
            }
        }
        $writer = [IO.BinaryWriter]::new($stream)
        # A zero bit depth lets .NET Framework infer it from the embedded PNG.
        $writer.Write([byte[]](0,0,1,0,1,0,40,40,0,0,1,0,0,0,0,0,0,0,22,0,0,0))
        $image.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
        $stream.Position = 14
        $writer.Write([int]($stream.Length-22))
        $stream.Position = 0
        return [Drawing.Icon]::new($stream,40,40)
    } finally {
        $stream.Dispose()
        $brush.Dispose()
        $graphics.Dispose()
        $image.Dispose()
    }
}

function Open-FightLog([string]$url) {
    try { [void][Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{FileName=$url; UseShellExecute=$true}) }
    catch { [Console]::Error.WriteLine($_.Exception.Message) }
}

function New-FightLogToast([string]$title,[string]$body,[string]$url) {
    $doc = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]::new()
    $doc.LoadXml('<toast activationType="protocol"><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
    $doc.DocumentElement.SetAttribute('launch',$url)
    $texts = $doc.GetElementsByTagName('text')
    $texts.Item(0).InnerText = $title
    $texts.Item(1).InnerText = $body
    return [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime]::new($doc)
}

function Show-FightLogNotification([string]$title,[string]$body,[string]$url) {
    if (!$url.StartsWith($script:origin+'/',[StringComparison]::Ordinal) -or
        $url.Substring($script:origin.Length) -cnotmatch '^/#(record|history(/[a-zA-Z0-9_-]+)?)\z') { throw 'Invalid FightLog notification URL' }
    try {
        $toast = New-FightLogToast $title $body $url
        if (!$script:notifier) {
            # Register a per-user display name for this unpackaged desktop app.
            $appId = 'SF6.FightLog'
            $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\AppUserModelId\$appId")
            try { $key.SetValue('DisplayName','SF6 FightLog') } finally { $key.Dispose() }
            $script:notifier = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]::CreateToastNotifier($appId)
        }
        $script:notifier.Show($toast)
    } catch {
        [Console]::Error.WriteLine($_.Exception.Message)
        $script:balloonUrl = $url
        $tray.ShowBalloonTip(5000,$title,$body,[Windows.Forms.ToolTipIcon]::Info)
    }
}

function Set-FightLogStatus($message) {
    $phase = if ($message.phase) { $message.phase } elseif ($message.recording) { 'recording' } else { 'waiting' }
    $labels = @{waiting='待機中'; recording='録画中'; saving='保存中'; failed='要確認'}
    $exitItem.Enabled = !$message.recording -and !$message.saving
    $tray.Icon = $icons[$phase]
    $tray.Text = 'SF6 FightLog　' + $labels[$phase]
}

$tray = [Windows.Forms.NotifyIcon]::new()
$menu = [Windows.Forms.ContextMenuStrip]::new()
$timer = [Windows.Forms.Timer]::new()
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8)
$icons = @{}
try {
    foreach ($phase in 'waiting','recording','saving','failed') {
        $icons[$phase] = New-FightLogIcon $phase
    }
    $menu.Items.Add('録画画面を開く').add_Click({ Open-FightLog "$script:origin/#record" })
    $menu.Items.Add('対戦履歴を開く').add_Click({ Open-FightLog "$script:origin/#history" })
    [void]$menu.Items.Add([Windows.Forms.ToolStripSeparator]::new())
    $exitItem = $menu.Items.Add('FightLogを終了')
    $exitItem.add_Click({ [Console]::WriteLine('exit-request') })
    $tray.ContextMenuStrip = $menu
    $tray.add_MouseClick({ if ($_.Button -eq 'Left') { Open-FightLog "$script:origin/#record" } })
    $tray.add_BalloonTipClicked({ if ($script:balloonUrl) { Open-FightLog $script:balloonUrl } })

    # Keep the STA message pump responsive while waiting for the next line.
    $script:next = $reader.ReadLineAsync()
    $timer.Interval = 200
    $timer.add_Tick({
        try {
            while ($script:next.IsCompleted) {
                $line = $script:next.GetAwaiter().GetResult()
                if ($null -eq $line) { [Windows.Forms.Application]::ExitThread(); return }
                $script:next = $reader.ReadLineAsync()
                $message = ConvertFrom-Json -InputObject $line
                switch ($message.type) {
                    'quit' { [Windows.Forms.Application]::ExitThread(); return }
                    'init' {
                        $uri = [Uri]$message.origin
                        if ($uri.Host -ne '127.0.0.1' -or $uri.Scheme -ne 'http' -or
                            $message.origin -cne "http://127.0.0.1:$($uri.Port)") { throw 'Invalid FightLog origin' }
                        $script:origin = $message.origin
                        Set-FightLogStatus $message
                        $tray.Visible = $true
                        [Console]::WriteLine('active')
                    }
                    'state' { Set-FightLogStatus $message }
                    'notify' {
                        if (!$script:origin) { throw 'Missing FightLog origin' }
                        Show-FightLogNotification $message.title $message.body $message.url
                    }
                }
            }
        } catch {
            [Console]::Error.WriteLine($_.Exception.Message)
            if ($script:next.IsFaulted) { [Windows.Forms.Application]::ExitThread() }
        }
    })
    $timer.Start()
    [Console]::WriteLine('ready')
    [Windows.Forms.Application]::Run()
} finally {
    $timer.Dispose()
    $tray.Visible = $false
    $tray.Dispose()
    foreach ($icon in $icons.Values) { $icon.Dispose() }
    $menu.Dispose()
    $reader.Dispose()
}
