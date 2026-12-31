# Called after Node has verified the dedicated profile and all outputs idle.
# Never force shutdown. A tray-minimized OBS has no MainWindowHandle.
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$root = Split-Path -Parent $PSScriptRoot
$expected = [IO.Path]::GetFullPath((Join-Path $root 'runtime\obs\bin\64bit\obs64.exe'))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FightLogObs {
    delegate bool EnumProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    public static bool RequestExit(uint pid) {
        IntPtr target = IntPtr.Zero;
        int matches = 0;
        EnumWindows(delegate(IntPtr h, IntPtr p) {
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner != pid) return true;
            var title = new StringBuilder(1024);
            GetWindowText(h, title, title.Capacity);
            if (title.ToString().StartsWith("OBS ", StringComparison.Ordinal) && title.ToString().Contains("FightLog")) {
                target = h;
                ++matches;
            }
            return true;
        }, IntPtr.Zero);
        uint finalOwner;
        return matches == 1 && GetWindowThreadProcessId(target, out finalOwner) != 0 && finalOwner == pid &&
            PostMessage(target, 0x0010, IntPtr.Zero, IntPtr.Zero);
    }
}
'@
$owners = @(Get-NetTCPConnection -State Listen -LocalPort 4469 | Select-Object -ExpandProperty OwningProcess -Unique)
if ($owners.Count -ne 1) { throw 'Ambiguous OBS socket owner' }
$obs = Get-Process -Id $owners[0]
if ($obs.MainModule.FileName -ne $expected) { throw 'Not the dedicated OBS executable' }
$command = (Get-CimInstance Win32_Process -Filter "ProcessId=$($obs.Id)").CommandLine
if ($command -notmatch '(?:^|\s)--portable(?:\s|$)' -or $command -notmatch '(?:^|\s)--profile\s+FightLog(?:\s|$)') {
    throw 'Not launched with the FightLog profile'
}
if ($obs.HasExited) { return }
if (![FightLogObs]::RequestExit($obs.Id) -or !$obs.WaitForExit(8000)) { throw 'Dedicated OBS did not close' }
