using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Launcher {
    [STAThread]
    private static void Main() {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(root, "gui.ps1");
        if (!File.Exists(script) || !File.Exists(Path.Combine(root, "runtime", "node.exe"))) {
            MessageBox.Show("请完整解压工具包，保留程序旁的文件和子文件夹。", "无法启动");
            return;
        }
        try {
            Process.Start(new ProcessStartInfo {
                FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe"),
                Arguments = "-NoProfile -ExecutionPolicy Bypass -STA -File \"" + script + "\"",
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        } catch (Exception e) {
            MessageBox.Show(e.Message, "启动失败");
        }
    }
}
