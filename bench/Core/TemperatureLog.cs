namespace Zerobit.Bench;

/// <summary>温度のセンサー1つ。Kind は LibreHardwareMonitor の HardwareType の名前（Cpu・GpuNvidia など）</summary>
public sealed record Sensor(string Kind, string Name, float? Value);

/// <summary>検査中の CPU・GPU の最高温度を残す</summary>
public sealed class TemperatureLog
{
    // CPU 全体の温度を表すセンサー（先にあるものを使う）。どれもなければ、残りの高いもの
    private static readonly string[] CpuNames = ["Core (Tctl/Tdie)", "Core (Tdie)", "CPU Package", "Core (Tctl)", "Core Max"];
    private readonly Lock _lock = new();
    private double? _cpu;
    private double? _gpu;

    /// <summary>1回分の読み取りを足す。ありえない値（0 以下・150 を超える）は捨てる</summary>
    public void Add(IEnumerable<Sensor> sensors)
    {
        var valid = sensors.Where(s => s.Value is > 0 and <= 150 && !s.Name.Contains("Distance", StringComparison.OrdinalIgnoreCase)).ToList();
        var cpu = valid.Where(s => s.Kind == "Cpu").ToList();
        var chosen = CpuNames.Select(n => cpu.FirstOrDefault(s => s.Name == n)).FirstOrDefault(s => s is not null)?.Value ?? cpu.Max(s => s.Value);
        // GPU は「GPU Core」。ホットスポットやメモリの温度は、基幹システムの上限（コアの温度）と比べられないので使わない
        var gpu = valid.Where(s => s.Kind.StartsWith("Gpu", StringComparison.Ordinal) && s.Name == "GPU Core").Max(s => s.Value);
        lock (_lock)
        {
            if (chosen > (_cpu ?? 0)) _cpu = chosen;
            if (gpu > (_gpu ?? 0)) _gpu = gpu;
        }
    }

    public IReadOnlyList<Result> Results(string? toolVersion, string? cpuProblem = null)
    {
        lock (_lock)
        {
            return
            [
                _cpu is { } c ? Result.Of(Metric.CpuMaxC, c, toolVersion) : Result.Failed(Metric.CpuMaxC, cpuProblem ?? "CPU の温度のセンサーを読めませんでした"),
                _gpu is { } g ? Result.Of(Metric.GpuMaxC, g, toolVersion) : Result.Failed(Metric.GpuMaxC, "GPU の温度のセンサーがないか、読めませんでした"),
            ];
        }
    }
}
