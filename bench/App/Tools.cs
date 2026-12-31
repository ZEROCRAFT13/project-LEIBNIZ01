using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace Zerobit.Bench.App;

/// <summary>測るソフトを動かす。どれも、失敗したら理由を結果に入れて次へ進む</summary>
internal static class Tools
{
    public static async Task<(int Code, string Output)> RunAsync(string file, string arguments, TimeSpan timeout)
    {
        using var p = Process.Start(new ProcessStartInfo(file, arguments)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
        }) ?? throw new InvalidOperationException("起動できません");
        using var limit = new CancellationTokenSource(timeout);
        try
        {
            var error = p.StandardError.ReadToEndAsync(limit.Token);
            var output = await p.StandardOutput.ReadToEndAsync(limit.Token);
            await p.WaitForExitAsync(limit.Token);
            return (p.ExitCode, output + await error);
        }
        catch (OperationCanceledException)
        {
            p.Kill(entireProcessTree: true);
            throw new TimeoutException($"{timeout.TotalMinutes:0}分たっても終わりませんでした");
        }
    }

    public static async Task<List<Result>> DiskSpdAsync(string exe, string workDir)
    {
        if (!File.Exists(exe)) return [.. DiskSpd.Tests.Select(t => Result.Failed(t.Metric, "DiskSpd がありません"))];
        if (new DriveInfo(Path.GetPathRoot(workDir)!).AvailableFreeSpace < DiskSpd.FileBytes * 4) return [.. DiskSpd.Tests.Select(t => Result.Failed(t.Metric, "SSD の空きが足りません"))];
        var file = Path.Combine(workDir, "diskspd.dat");
        var results = new List<Result>();
        foreach (var t in DiskSpd.Tests)
        {
            try
            {
                var (code, output) = await RunAsync(exe, $"{t.Arguments} \"{file}\"", TimeSpan.FromMinutes(3));
                results.Add(code == 0 ? DiskSpd.Parse(t, output) : Result.Failed(t.Metric, $"DiskSpd が失敗しました（{code}）"));
            }
            catch (Exception e) when (e is TimeoutException or InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                results.Add(Result.Failed(t.Metric, $"DiskSpd：{e.Message}"));
            }
        }
        return results;
    }

    /// <summary>Cinebench は画面のアプリなので、公式の案内どおり start /b /wait を付けて、出力を受け取る。出力は読めなかったときのために残す</summary>
    public static async Task<Result> CinebenchAsync(string exe, string metric, string option, string logFile)
    {
        if (!File.Exists(exe)) return Result.Failed(metric, "Cinebench がありません");
        try
        {
            var (_, output) = await RunAsync("cmd.exe", $"/d /s /c \"start /b /wait \"parentconsole\" \"{exe}\" {option}\"", TimeSpan.FromMinutes(40));
            await File.WriteAllTextAsync(logFile, output);
            return Cinebench.Parse(metric, output, FileVersionInfo.GetVersionInfo(exe).ProductVersion);
        }
        catch (Exception e) when (e is TimeoutException or InvalidOperationException or IOException or System.ComponentModel.Win32Exception)
        {
            return Result.Failed(metric, $"Cinebench：{e.Message}");
        }
    }

    // ---- 温度を読む部品（PawnIO）。検査の間だけ入れて、終わったら消す ----

    private const string PawnIoKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO";

    private static string? PawnIoUninstall()
    {
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var key = root.OpenSubKey(PawnIoKey);
            if (key is not null) return key.GetValue("UninstallString") as string ?? "";
        }
        return null;
    }

    public static bool PawnIoInstalled => PawnIoUninstall() is not null;

    /// <summary>入れられたら true。もう入っているときは呼ばない（この検査で入れたものだけを、あとで消すため）</summary>
    public static async Task<bool> InstallPawnIoAsync(string setup)
    {
        if (!File.Exists(setup)) return false;
        try
        {
            await RunAsync(setup, "-install -silent", TimeSpan.FromMinutes(3));
        }
        catch (Exception e) when (e is TimeoutException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            Console.WriteLine($"  PawnIO を入れられませんでした：{e.Message}");
        }
        return PawnIoInstalled;
    }

    /// <summary>消せたら true。消し方は、PawnIO が Windows に登録したもの（UninstallString）を使う</summary>
    public static async Task<bool> UninstallPawnIoAsync()
    {
        var command = PawnIoUninstall();
        if (string.IsNullOrWhiteSpace(command)) return command is null;
        try
        {
            await RunAsync("cmd.exe", $"/d /s /c \"{command} -silent\"", TimeSpan.FromMinutes(3));
        }
        catch (Exception e) when (e is TimeoutException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            Console.WriteLine($"  PawnIO を消せませんでした：{e.Message}");
        }
        return !PawnIoInstalled;
    }

    // ---- 検査の間、画面を消さず、スリープさせない ----

    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint flags);

    public static void KeepAwake(bool on) => SetThreadExecutionState(on ? 0x80000000u | 0x1u | 0x2u : 0x80000000u);
}
