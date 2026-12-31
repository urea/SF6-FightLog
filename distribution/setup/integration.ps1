#Requires -Version 5.1
# Windows registration is per user and per installation. Never change another copy.
function Get-FightLogIdentity([string]$Root) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Root.ToUpperInvariant()))).Replace('-','').Substring(0,16) }
    finally { $sha.Dispose() }
    return "SF6.FightLog.$key"
}

function Set-FightLogRegistration([string]$Root, [string]$Version, [switch]$Remove) {
    $keyName = Get-FightLogIdentity $Root
    $base = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
    $hkcu = [Microsoft.Win32.Registry]::CurrentUser
    $path = "$base\$keyName"
    $key = $hkcu.OpenSubKey($path)
    if ($key) {
        try { if ($key.GetValue('InstallLocation') -ne $Root) { throw '別のアプリの登録があります。' } }
        finally { $key.Dispose() }
    }
    $programs = [Environment]::GetFolderPath('Programs')
    $group = Join-Path $programs 'SF6 FightLog'
    $shell = New-Object -ComObject WScript.Shell
    if (!$Remove) { [void][IO.Directory]::CreateDirectory($group) }
    if ([IO.Directory]::Exists($group)) {
        if ([IO.File]::GetAttributes($group) -band [IO.FileAttributes]::ReparsePoint) { throw 'スタートメニューのリンクを確認してください。' }
        foreach ($menu in @(@('SF6 FightLog','start.cmd'),@('保存先変更とバックアップ','Data.cmd'),@('更新と復元','Update.cmd'),@('アンインストール','Uninstall.cmd'))) {
            $target = Join-Path $Root $menu[1]
            foreach ($suffix in @(''," ($keyName)")) {
                $file = Join-Path $group ($menu[0]+$suffix+'.lnk')
                $exists = [IO.File]::Exists($file)
                if ($exists -and ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) { continue }
                $link = $shell.CreateShortcut($file)
                if ($exists -and ($link.TargetPath -ne $target -or $link.WorkingDirectory -ne $Root -or $link.Description -ne $keyName)) { continue }
                if ($Remove) {
                    if ($exists) { [IO.File]::Delete($file) }
                } else {
                    $link.WorkingDirectory = $Root
                    $link.TargetPath = $target
                    $link.Description = $keyName
                    $link.Save()
                    break
                }
            }
        }
        if ($Remove -and ![IO.Directory]::GetFileSystemEntries($group).Length) { [IO.Directory]::Delete($group) }
    }
    if ($Remove) {
        $hkcu.DeleteSubKey($path,$false)
        # Only this installation's shortcut can be removed, even if node.exe is missing.
        $file = Join-Path ([Environment]::GetFolderPath('Startup')) 'SF6 FightLog.lnk'
        $login = Join-Path $Root 'lib\windows-login.ps1'
        if ([IO.File]::Exists($file) -and !([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) {
            $link = $shell.CreateShortcut($file)
            if ($link.WorkingDirectory -eq $Root -and $link.TargetPath -eq (Join-Path $PSHOME 'powershell.exe') -and
                $link.Arguments.IndexOf((' -File "{0}" -Mode Run ' -f $login),[StringComparison]::OrdinalIgnoreCase) -ge 0) { [IO.File]::Delete($file) }
        }
        # Toast name is shared by copies. Preserve it if any other copy is registered.
        $apps = $hkcu.OpenSubKey($base)
        if ($apps) {
            try { $others = @($apps.GetSubKeyNames() | Where-Object { $_ -like 'SF6.FightLog.*' }) }
            finally { $apps.Dispose() }
            if (!$others.Count -and ![IO.File]::Exists($file)) {
                $name = 'Software\Classes\AppUserModelId\SF6.FightLog'
                $toast = $hkcu.OpenSubKey($name)
                if ($toast) {
                    try { $ours = $toast.ValueCount -eq 1 -and $toast.SubKeyCount -eq 0 -and $toast.GetValue('DisplayName') -eq 'SF6 FightLog' }
                    finally { $toast.Dispose() }
                    if ($ours) { $hkcu.DeleteSubKey($name,$false) }
                }
            }
        }
        return
    }
    $key = $hkcu.CreateSubKey($path)
    try {
        $key.SetValue('InstallLocation',$Root)
        $key.SetValue('DisplayName','SF6 FightLog')
        $key.SetValue('DisplayVersion',$Version)
        $key.SetValue('UninstallString',('"{0}\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "{1}\setup\uninstall.ps1"' -f $PSHOME,$Root))
        $key.SetValue('NoModify',1,[Microsoft.Win32.RegistryValueKind]::DWord)
        $key.SetValue('NoRepair',1,[Microsoft.Win32.RegistryValueKind]::DWord)
    } finally { $key.Dispose() }
}
