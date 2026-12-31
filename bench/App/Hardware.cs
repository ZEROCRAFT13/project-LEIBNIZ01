using System.Management;
using LibreHardwareMonitor.Hardware;

namespace Zerobit.Bench.App;

/// <summary>PC に付いている部品を読む（組立で登録した部品と、基幹システムが比べる）</summary>
internal static class Hardware
{
    private const int UsbBus = 7;

    public static Parts Read() => new(
        Query(@"root\CIMV2", "SELECT Name FROM Win32_Processor").Select(o => Text(o, "Name")).FirstOrDefault(s => s.Length > 0),
        [.. Query(@"root\CIMV2", "SELECT Name FROM Win32_VideoController").Select(o => Text(o, "Name")).Where(s => s.Length > 0)],
        [.. Query(@"root\Microsoft\Windows\Storage", "SELECT * FROM MSFT_PhysicalDisk").SelectMany(ReadDisk)]);

    // NVMe の SerialNumber は、ラベルのシリアルでなく別の番号のことがある。ラベルと同じものは AdapterSerialNumber に入るので、両方を送る
    private static IEnumerable<Disk> ReadDisk(ManagementBaseObject o) =>
        Text(o, "BusType") == UsbBus.ToString()
            ? []
            : new[] { Text(o, "AdapterSerialNumber"), Text(o, "SerialNumber") }.Where(s => s.Length > 0).Distinct().Select(s => new Disk(Text(o, "FriendlyName"), s));

    private static List<ManagementBaseObject> Query(string scope, string wql)
    {
        try
        {
            using var searcher = new ManagementObjectSearcher(scope, wql);
            return [.. searcher.Get().Cast<ManagementBaseObject>()];
        }
        catch (Exception e) when (e is ManagementException or System.Runtime.InteropServices.COMException or UnauthorizedAccessException)
        {
            Console.WriteLine($"  部品の情報を読めませんでした：{e.Message}");
            return [];
        }
    }

    private static string Text(ManagementBaseObject o, string name)
    {
        try
        {
            return o[name]?.ToString()?.Trim() ?? "";
        }
        catch (ManagementException)
        {
            return ""; // 古い Windows にはない項目
        }
    }
}

/// <summary>検査の間、1秒ごとに温度を読む</summary>
internal sealed class TemperatureRecorder : IDisposable
{
    private readonly Computer _computer = new() { IsCpuEnabled = true, IsGpuEnabled = true };
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _loop;
    public TemperatureLog Log { get; } = new();
    public static string Version => $"LibreHardwareMonitor {typeof(Computer).Assembly.GetName().Version?.ToString(3)}";

    public TemperatureRecorder()
    {
        _computer.Open();
        _loop = Task.Run(async () =>
        {
            while (!_stop.IsCancellationRequested)
            {
                try
                {
                    Log.Add(ReadOnce());
                }
                catch (Exception)
                {
                    // 1回読めなくても、次の1秒で読み直す。ずっと読めなければ「読めませんでした」として送る
                }
                await Task.Delay(1000, _stop.Token).ContinueWith(_ => { });
            }
        });
    }

    private List<Sensor> ReadOnce()
    {
        var list = new List<Sensor>();
        foreach (var h in _computer.Hardware)
        {
            h.Update();
            list.AddRange(h.Sensors.Where(s => s.SensorType == SensorType.Temperature).Select(s => new Sensor(h.HardwareType.ToString(), s.Name, s.Value)));
        }
        return list;
    }

    public void Dispose()
    {
        _stop.Cancel();
        _loop.Wait(TimeSpan.FromSeconds(10));
        _computer.Close();
        _stop.Dispose();
    }
}
