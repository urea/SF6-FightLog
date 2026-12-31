// Build with the .NET Framework 4.8 compiler. The release ZIP contains no
// personal data or third-party executables. Downloading tools is start.cmd's job.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class FightLogSetup
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 0)
        {
            // Unattended extraction must never launch the app, a browser, or a dialog.
            if (args.Length != 2 || (args[0] != "--extract" && args[0] != "--reinstall")) return 2;
            try { Extract(args[1],args[0] == "--reinstall"); return 0; }
            catch (InvalidDataException) { return 4; }
            catch (Exception) { return 1; }
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm());
        return 0;
    }

    private static void ValidateSegment(string name)
    {
        if (String.IsNullOrWhiteSpace(name) || name.EndsWith(".") || name.EndsWith(" ") ||
            name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
            Regex.IsMatch(name, @"^(CON|NUL|AUX|PRN|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(\.|$)",
                          RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            throw new InvalidDataException("フォルダ名またはファイル名に使えない文字があります。");
    }

    private static void CheckDirectory(string folder)
    {
        for (DirectoryInfo d = new DirectoryInfo(folder); d != null; d = d.Parent)
        {
            if (!d.Exists || (d.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("保存先の親フォルダが見つからないか、リンクを含んでいます。別の場所を選んでください。");
        }
    }

    internal static bool Preserved(string folder)
    {
        string marker = Path.Combine(folder, ".fightlog-preserved");
        if (!File.Exists(marker)) return false;
        CheckDirectory(folder);
        FileInfo info = new FileInfo(marker);
        return (info.Attributes & FileAttributes.ReparsePoint) == 0 && info.Length < 64 &&
               File.ReadAllText(marker) == "SF6-FightLog data v1" &&
               !File.Exists(Path.Combine(folder, ".fightlog-update.lock")) &&
               !File.Exists(Path.Combine(folder, "release.json"));
    }

    internal static string Destination(string input, bool reinstall)
    {
        string name = input.Replace('/', '\\').TrimEnd('\\');
        if (name.Contains(";")) throw new IOException("セミコロンを含まない保存先を選んでください。");
        if (String.IsNullOrWhiteSpace(name) || (Path.IsPathRooted(name) && !Regex.IsMatch(name, @"^[A-Za-z]:\\")))
            throw new IOException("PC内の保存先を指定してください。");
        string relative = name.Substring(Path.GetPathRoot(name).Length);
        foreach (string segment in relative.Split('\\')) ValidateSegment(segment);
        string dest = Path.GetFullPath(name);
        if (!Regex.IsMatch(dest, @"^[A-Za-z]:\\") || new DriveInfo(Path.GetPathRoot(dest)).DriveType == DriveType.Network)
            throw new IOException("ネットワークドライブには展開できません。");
        CheckDirectory(Path.GetDirectoryName(dest));
        if (reinstall && !Preserved(dest))
            throw new IOException("アンインストール時に残したデータのフォルダを選んでください。");
        if (!reinstall && (File.Exists(dest) || Directory.Exists(dest)))
            throw new IOException("同名のファイルかフォルダがあります。既存の環境を残すため、別の名前を指定してください。");
        return dest;
    }

    // Only restore the application itself. Never overwrite any existing data,
    // even when a future release adds files with names already present here.
    private static void Reinstall(string stage, string dest, Stack<string> created)
    {
        if (!Preserved(dest)) throw new IOException("再導入先を確認してください。");
        var targets = new Stack<string>();
        try {
            foreach (string source in Directory.GetFiles(stage,"*",SearchOption.AllDirectories)) {
                string relative = source.Substring(stage.Length+1);
                string first = relative.Split('\\')[0].ToLowerInvariant();
                if (new [] {"records","runtime","exports","personal","tools"}.Contains(first))
                    throw new IOException("保存データのフォルダに配布ファイルがあります。");
                string target = Path.Combine(dest,relative);
                string parent = Path.GetDirectoryName(target);
                var folders = new Stack<string>();
                for (string path=parent; !Directory.Exists(path); path=Path.GetDirectoryName(path)) folders.Push(path);
                foreach (string path in folders) {
                    CheckDirectory(Path.GetDirectoryName(path));
                    Directory.CreateDirectory(path);
                    targets.Push(path);
                }
                CheckDirectory(parent);
                File.Move(source,target);
                targets.Push(target);
            }
            File.Delete(Path.Combine(dest,".fightlog-preserved"));
        } catch {
            foreach (string target in targets) {
                try {
                    CheckDirectory(Path.GetDirectoryName(target));
                    if (Directory.Exists(target)) Directory.Delete(target,false);
                    else File.Delete(target);
                } catch { }
            }
            throw;
        }
        foreach (string path in created)
            try { if (Directory.Exists(path)) Directory.Delete(path,false); } catch { }
    }

    internal static string Extract(string input, bool reinstall)
    {
        string dest = Destination(input,reinstall);
        string parent = Path.GetDirectoryName(dest);
        string stage = Path.Combine(parent, "FightLog.tmp-" + Guid.NewGuid().ToString("N"));
        var created = new Stack<string>();
        try
        {
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("FightLog.zip"))
            {
                if (payload == null) throw new InvalidDataException("配布ファイルが見つかりません。");
                using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                {
                    var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach (ZipArchiveEntry item in zip.Entries)
                    {
                        string name = item.FullName.Replace('\\', '/');
                        if (name.EndsWith("/")) name = name.Substring(0, name.Length - 1);
                        foreach (string part in name.Split('/')) ValidateSegment(part);
                        if (!names.Add(name) || (item.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0 ||
                            ((item.ExternalAttributes >> 16) & 0xf000) == 0xa000)
                            throw new InvalidDataException("配布ファイルに重複した項目またはリンクがあります。");
                    }
                    foreach (string file in new[] { "start.cmd", "Setup.cmd", "Update.cmd", "release.json" })
                        if (!names.Contains(file)) throw new InvalidDataException("配布ファイルに " + file + " がありません。");

                    // Stage on the same volume. Directory.Move fails if the destination
                    // already exists, even if it was created during extraction.
                    Directory.CreateDirectory(stage);
                    created.Push(stage);
                    foreach (ZipArchiveEntry item in zip.Entries)
                    {
                        string target = stage;
                        string[] parts = item.FullName.Replace('\\', '/').Split('/');
                        for (int i = 0; i < parts.Length - 1; ++i)
                        {
                            target = Path.Combine(target, parts[i]);
                            if (!Directory.Exists(target))
                            {
                                CheckDirectory(Path.GetDirectoryName(target));
                                Directory.CreateDirectory(target);
                                created.Push(target);
                            }
                        }
                        CheckDirectory(target);
                        if (parts[parts.Length - 1].Length == 0) continue;
                        string file = Path.Combine(target, parts[parts.Length - 1]);
                        using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        using (Stream source = item.Open())
                        {
                            created.Push(file);
                            source.CopyTo(output);
                            if (output.Length != item.Length) throw new InvalidDataException("ファイルを最後まで展開できませんでした。");
                        }
                    }
                }
            }
            CheckDirectory(stage);
            if (reinstall) Reinstall(stage,dest,created);
            else Directory.Move(stage, dest);
            return dest;
        }
        catch
        {
            foreach (string entry in created)
            {
                try
                {
                    CheckDirectory(Path.GetDirectoryName(entry));
                    if (Directory.Exists(entry)) Directory.Delete(entry, false);
                    else File.Delete(entry);
                }
                catch { /* Keep the original error. Never recursively remove unexpected data. */ }
            }
            throw;
        }
    }
}

internal sealed class SetupForm : Form
{
    private readonly TextBox location = new TextBox();
    private readonly Label free, steps, status;
    private readonly Button browse, setup, unpack;
    private static readonly Color Muted = Color.FromArgb(190, 198, 211);
    private static readonly Color Accent = Color.FromArgb(255, 123, 93);

    internal SetupForm()
    {
        Text = "FightLog セットアップ";
        Font = new Font("Yu Gothic UI", 10);
        BackColor = Color.FromArgb(24, 26, 32);
        ForeColor = Color.White;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        ClientSize = new Size(616, 349);
        Label title = Caption("FightLog", 14, 38);
        title.Font = new Font(Font.FontFamily, 18, FontStyle.Bold | FontStyle.Italic);
        title.ForeColor = Accent;
        Caption("保存先　　新しいフォルダ、または以前のデータを残したフォルダ", 64, 24);
        location.SetBounds(22, 94, 475, 30);
        location.AccessibleName = "FightLog の保存先";
        location.BackColor = Color.FromArgb(40, 44, 54);
        location.ForeColor = Color.White;
        location.BorderStyle = BorderStyle.FixedSingle;
        Controls.Add(location);
        browse = ActionButton("参照…", 506, 91, 88, ChooseParent);
        free = Caption("", 127, 24);
        free.ForeColor = Muted;
        steps = Caption("初回　「セットアップして起動」で必要なツールを取得します（約450 MB）。\r\n更新　「展開のみ」を選び、スタートメニューから「更新と復元」を開きます。", 158, 52);
        status = Caption("", 216, 68);
        status.AutoEllipsis = true;
        status.ForeColor = Accent;
        setup = ActionButton("セットアップして起動", 418, 292, 176, delegate {
            if (location.ReadOnly) OpenFolder();
            else Install(true);
        });
        setup.BackColor = Accent;
        setup.ForeColor = Color.Black;
        unpack = ActionButton("展開のみ", 268, 292, 140, delegate {
            if (location.ReadOnly) CopyPath();
            else Install(false);
        });
        Button close = ActionButton("閉じる", 22, 292, 90, delegate { Close(); });
        CancelButton = close;
        location.TextChanged += delegate { status.Text = ""; ShowSpace(); };
        Suggest(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
    }

    private Label Caption(string text, int y, int height)
    {
        var label = new Label { Text = text, UseMnemonic = false };
        label.SetBounds(20, y, 576, height);
        Controls.Add(label);
        return label;
    }

    private Button ActionButton(string text, int x, int y, int width, EventHandler click)
    {
        var button = new Button { Text = text, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(49, 54, 66) };
        button.FlatAppearance.BorderSize = 0;
        button.SetBounds(x, y, width, 36);
        button.Click += click;
        Controls.Add(button);
        return button;
    }

    private void Suggest(string parent)
    {
        string folder = Path.Combine(parent, "FightLog");
        try {
            if (FightLogSetup.Preserved(parent)) folder = parent;
            if (FightLogSetup.Preserved(folder)) {
                location.Text = folder;
                status.Text = "前回のデータを検出しました。「セットアップして起動」で引き継げます。";
                return;
            }
        } catch (Exception) { /* Do not suggest an inaccessible saved library. */ }
        string candidate = folder;
        for (int i = 1; File.Exists(candidate) || Directory.Exists(candidate); ++i)
            candidate = folder + "-Update" + (i == 1 ? "" : "-" + i);
        location.Text = candidate;
        status.Text = candidate == folder ? "次回からは、このフォルダの start.cmd で起動できます。"
                                          : "同名のフォルダがあるため、別の保存先を提案しています。\r\n録画や設定を引き継ぐ場合は「展開のみ」を選んでください。";
    }

    private void ChooseParent(object sender, EventArgs e)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = "FightLog フォルダを作成する場所を選んでください。";
            dialog.ShowNewFolderButton = false;
            if (dialog.ShowDialog(this) == DialogResult.OK) Suggest(dialog.SelectedPath);
        }
    }

    private void ShowSpace()
    {
        free.ForeColor = Muted;
        free.Text = "初回の空き容量の目安　3 GB ＋ 録画分";
        if (!Regex.IsMatch(location.Text, @"^[A-Za-z]:[\\/]")) return;
        try
        {
            var drive = new DriveInfo(Path.GetPathRoot(location.Text));
            if (drive.DriveType == DriveType.Fixed || drive.DriveType == DriveType.Removable)
            {
                double space = drive.AvailableFreeSpace / 1e9;
                free.Text = String.Format("{0} の空き　{1:N1} GB　　初回の目安　3 GB ＋ 録画分", drive.Name, space);
                if (space < 3) {
                    free.ForeColor = Accent;
                    free.Text += "　　空き容量が少なめです";
                }
            }
        }
        catch (Exception) { /* A path may be incomplete during typing. */ }
    }

    private void CopyPath()
    {
        try {
            Clipboard.SetText(location.Text);
            status.Text = "保存先をコピーしました。";
        }
        catch (Exception) {
            location.Focus();
            location.SelectAll();
            status.Text = "保存先を選択しました。Ctrl＋C でコピーしてください。";
        }
    }

    private void OpenFolder()
    {
        try { Process.Start(new ProcessStartInfo(location.Text) { UseShellExecute = true }); }
        catch (Exception) { status.Text = "フォルダを開けませんでした。上の保存先をエクスプローラーに貼り付けてください。"; }
    }

    private void Install(bool launch)
    {
        if (!Regex.IsMatch(location.Text, @"^[A-Za-z]:[\\/]")) {
            status.Text = "「参照」から、このPCで保存に使うドライブまたはフォルダを選んでください。";
            return;
        }
        string dir;
        try {
            bool resume = FightLogSetup.Preserved(location.Text);
            if (resume && !launch) { status.Text = "展開のみの場合は空きフォルダ名を指定してください。"; return; }
            if (resume && MessageBox.Show(this,"以前のデータを残したフォルダに本体を再インストールしますか？\r\n"+location.Text,
                "FightLog",MessageBoxButtons.OKCancel,MessageBoxIcon.Question)!=DialogResult.OK) return;
            dir = FightLogSetup.Extract(location.Text,resume);
        }
        catch (UnauthorizedAccessException) { status.Text = "書き込めません。「参照」から自分がファイルを保存できる場所を選んでください。"; return; }
        catch (PathTooLongException) { status.Text = "保存先の名前が長すぎます。ドライブの直下など、短い場所を選んでください。"; return; }
        catch (Exception ex) { status.Text = "展開できませんでした。 " + ex.Message; return; }
        location.Text = dir;
        location.ReadOnly = true;
        browse.Enabled = false;
        setup.Text = "フォルダを開く";
        unpack.Text = "保存先をコピー";
        if (!launch) {
            steps.Text = "更新　今までのフォルダの Update.cmd で上の保存先を選びます。\r\n旧版が入力式の場合は「保存先をコピー」でパスをコピーできます。";
            status.Text = "展開しました。更新後も今までのフォルダの start.cmd を使います。\r\n初めて使う場合は、上の保存先の start.cmd を開いてください。";
            return;
        }
        steps.Text = "次回の起動　上の保存先の start.cmd を開きます。\r\n対戦相談　　自分の Codex で同じフォルダを開きます（任意）。";
        try
        {
            var cmd = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), @"/d /c .\start.cmd");
            cmd.WorkingDirectory = dir;
            cmd.UseShellExecute = true;
            Process.Start(cmd);
            status.Text = "初回の準備を開始しました。ブラウザが開くまでお待ちください。\r\n進捗を表示する別ウィンドウは、FightLog を使う間は開いておいてください。";
        }
        catch (Exception ex) { status.Text = "展開済みです。保存先の start.cmd を開いてください。 " + ex.Message; }
    }
}
