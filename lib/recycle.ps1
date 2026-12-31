param([Parameter(Mandatory=$true)][string]$Payload)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $json = $utf8.GetString([Convert]::FromBase64String($Payload)).Trim()
    if (-not $json.StartsWith('[') -or -not $json.EndsWith(']')) { throw 'Expected an array.' }
    $paths = ConvertFrom-Json -InputObject $json
    if (@($paths).Count -lt 1 -or @($paths).Count -gt 3) { throw 'Invalid folder count.' }
    foreach ($path in $paths) {
        if ($path -isnot [string] -or $path -notmatch '^[A-Za-z]:\\[^:]+$') { throw 'Expected an absolute local path.' }
        $folder = [IO.DirectoryInfo]::new($path)
        if (-not $folder.Exists -or -not $folder.Parent -or $folder.FullName -ne $path -or
            ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid folder.' }
    }

    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;

// Shell interfaces in SDK vtable order. Unused operation slots are never called.
[ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileOperation {
    void Advise();
    void Unadvise();
    void SetOperationFlags(uint flags);
    void SetProgressMessage();
    void SetProgressDialog();
    void SetProperties();
    void SetOwnerWindow();
    void ApplyPropertiesToItem();
    void ApplyPropertiesToItems();
    void RenameItem();
    void RenameItems();
    void MoveItem();
    void MoveItems();
    void CopyItem();
    void CopyItems();
    void DeleteItem(IntPtr item, IFileOperationProgressSink sink);
    void DeleteItems();
    void NewItem();
    [PreserveSig] int PerformOperations();
    [return: MarshalAs(UnmanagedType.Bool)] bool GetAnyOperationsAborted();
}

[ComVisible(true), Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperationProgressSink {
    [PreserveSig] int StartOperations();
    [PreserveSig] int FinishOperations(int result);
    [PreserveSig] int PreRenameItem(uint f, IntPtr i, IntPtr name);
    [PreserveSig] int PostRenameItem(uint f, IntPtr i, IntPtr name, int hr, IntPtr dest);
    [PreserveSig] int PreMoveItem(uint f, IntPtr i, IntPtr folder, IntPtr name);
    [PreserveSig] int PostMoveItem(uint f, IntPtr i, IntPtr folder, IntPtr name, int hr, IntPtr dest);
    [PreserveSig] int PreCopyItem(uint f, IntPtr i, IntPtr folder, IntPtr name);
    [PreserveSig] int PostCopyItem(uint f, IntPtr i, IntPtr folder, IntPtr name, int hr, IntPtr dest);
    [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
    [PreserveSig] int PostDeleteItem(uint flags, IntPtr item, int hrDelete, IntPtr recycled);
    [PreserveSig] int PreNewItem(uint f, IntPtr folder, IntPtr name);
    [PreserveSig] int PostNewItem(uint f, IntPtr folder, IntPtr name, IntPtr template, uint attrs, int hr, IntPtr dest);
    [PreserveSig] int UpdateProgress(uint total, uint done);
    [PreserveSig] int ResetTimer();
    [PreserveSig] int PauseTimer();
    [PreserveSig] int ResumeTimer();
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class RecycleSink : IFileOperationProgressSink {
    const int E_ABORT = unchecked((int)0x80004004);
    const uint TSF_DELETE_RECYCLE_IF_POSSIBLE = 0x80;
    bool allowed;
    public bool Confirmed { get; private set; }

    public int PreDeleteItem(uint flags, IntPtr item) {
        allowed = (flags & TSF_DELETE_RECYCLE_IF_POSSIBLE) != 0;
        if (!allowed) Console.Error.WriteLine("Shell declined recycling (flags 0x{0:X}).", flags);
        return allowed ? 0 : E_ABORT;
    }
    public int PostDeleteItem(uint flags, IntPtr item, int hrDelete, IntPtr recycled) {
        Confirmed = allowed && hrDelete >= 0 && recycled != IntPtr.Zero;
        if (!Confirmed) Console.Error.WriteLine("No recycled item (result 0x{0:X8}).", hrDelete);
        return Confirmed ? 0 : E_ABORT;
    }
    public int StartOperations() { return 0; }
    public int FinishOperations(int result) { return 0; }
    public int PreRenameItem(uint f, IntPtr i, IntPtr name) { return E_ABORT; }
    public int PostRenameItem(uint f, IntPtr i, IntPtr name, int hr, IntPtr dest) { return E_ABORT; }
    public int PreMoveItem(uint f, IntPtr i, IntPtr folder, IntPtr name) { return E_ABORT; }
    public int PostMoveItem(uint f, IntPtr i, IntPtr folder, IntPtr name, int hr, IntPtr dest) { return E_ABORT; }
    public int PreCopyItem(uint f, IntPtr i, IntPtr folder, IntPtr name) { return E_ABORT; }
    public int PostCopyItem(uint f, IntPtr i, IntPtr folder, IntPtr name, int hr, IntPtr dest) { return E_ABORT; }
    public int PreNewItem(uint f, IntPtr folder, IntPtr name) { return E_ABORT; }
    public int PostNewItem(uint f, IntPtr folder, IntPtr name, IntPtr template, uint attrs, int hr, IntPtr dest) { return E_ABORT; }
    public int UpdateProgress(uint total, uint done) { return 0; }
    public int ResetTimer() { return 0; }
    public int PauseTimer() { return 0; }
    public int ResumeTimer() { return 0; }
}

public static class FightLogRecycle {
    const uint FOFX_RECYCLEONDELETE = 0x80000, FOFX_EARLYFAILURE = 0x100000;
    const uint FOF_ALLOWUNDO = 0x40, FOF_SILENT = 4, FOF_NOCONFIRMATION = 0x10, FOF_NOERRORUI = 0x400, FOF_NO_CONNECTED_ELEMENTS = 0x2000;

    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IntPtr item);

    public static void Run(string[] paths) {
        var id = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        var cls = Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09"), true);
        var op = (IFileOperation)Activator.CreateInstance(cls);
        var sinks = new RecycleSink[paths.Length];
        try {
            op.SetOperationFlags(FOFX_RECYCLEONDELETE | FOF_ALLOWUNDO | FOFX_EARLYFAILURE | FOF_SILENT |
                                 FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_NO_CONNECTED_ELEMENTS);
            for (int i = 0; i < paths.Length; i++) {
                IntPtr item;
                SHCreateItemFromParsingName(paths[i], IntPtr.Zero, ref id, out item);
                try {
                    sinks[i] = new RecycleSink();
                    op.DeleteItem(item, sinks[i]);
                } finally { Marshal.Release(item); }
            }
            int hr = op.PerformOperations();
            bool aborted = op.GetAnyOperationsAborted();
            Marshal.ThrowExceptionForHR(hr);
            if (aborted) throw new IOException("Shell operation cancelled.");
            for (int i = 0; i < paths.Length; i++)
                if (!sinks[i].Confirmed || Directory.Exists(paths[i]))
                    throw new IOException("Recycle Bin move not confirmed.");
        } finally { Marshal.FinalReleaseComObject(op); }
    }
}
'@
    [FightLogRecycle]::Run([string[]]$paths)
    [Console]::WriteLine('RECYCLED')
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
