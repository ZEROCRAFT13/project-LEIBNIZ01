using System.Text.Json;
using System.Text.Json.Serialization;

namespace Zerobit.Bench;

/// <summary>測る項目の名前。基幹システムの app/src/lib/benchmark-calc.ts の METRICS と同じにする</summary>
public static class Metric
{
    public const string CpuMaxC = "cpu_max_c";
    public const string GpuMaxC = "gpu_max_c";
    public const string StressMinutes = "stress_minutes";
    public const string SsdSeqRead = "ssd_seq_read";
    public const string SsdSeqWrite = "ssd_seq_write";
    public const string SsdRndRead = "ssd_rnd_read";
    public const string SsdRndWrite = "ssd_rnd_write";
    public const string CinebenchMulti = "cinebench_multi";
    public const string CinebenchSingle = "cinebench_single";
}

public sealed record Disk(string Model, string Serial);
public sealed record Parts(string? Cpu, IReadOnlyList<string> Gpus, IReadOnlyList<Disk> Disks);

/// <summary>1つの項目の結果。値か、測れなかった理由のどちらか一方だけを持つ</summary>
public sealed record Result
{
    private const int MaxError = 200;

    public string Metric { get; }
    public double? Value { get; }
    public string? Error { get; }
    public string? ToolVersion { get; }
    public string? Conditions { get; }

    private Result(string metric, double? value, string? error, string? toolVersion, string? conditions) =>
        (Metric, Value, Error, ToolVersion, Conditions) = (metric, value, error, toolVersion, conditions);

    /// <summary>測れた値。0 以下や数でないものは「測れなかった」にする（読めないセンサーが 0 を返すことがあるため）</summary>
    public static Result Of(string metric, double value, string? toolVersion = null, string? conditions = null) =>
        double.IsFinite(value) && value > 0
            ? new(metric, value, null, toolVersion, conditions)
            : Failed(metric, "値が 0 か、読めない値でした");

    public static Result Failed(string metric, string reason)
    {
        var text = string.IsNullOrWhiteSpace(reason) ? "理由が分かりません" : reason.Trim();
        return new(metric, null, text.Length <= MaxError ? text : text[..MaxError], null, null);
    }
}

public sealed record Report(Parts Parts, IReadOnlyList<Result> Results)
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public string ToJson() => JsonSerializer.Serialize(this, Json);
}
