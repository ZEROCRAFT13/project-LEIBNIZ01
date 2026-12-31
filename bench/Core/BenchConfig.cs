using System.Text.Json;

namespace Zerobit.Bench;

/// <summary>bench.json の中身。合言葉などの秘密は入れない（USB を落としても困らないように）</summary>
public sealed record BenchConfig
{
    /// <summary>基幹システムの URL（例：https://example.com）</summary>
    public string ServerUrl { get; init; } = "";
    public string DiskSpd { get; init; } = @"tools\diskspd.exe";
    public string Cinebench { get; init; } = @"tools\Cinebench\Cinebench.exe";
    /// <summary>温度を読む部品（PawnIO）のインストーラー。検査の間だけ入れる</summary>
    public string PawnIo { get; init; } = @"tools\PawnIO_setup.exe";
    /// <summary>負荷試験の目安の時間（分）</summary>
    public int StressMinutes { get; init; } = 60;

    public static BenchConfig Parse(string json)
    {
        BenchConfig config;
        try
        {
            config = JsonSerializer.Deserialize<BenchConfig>(json, Report.Json) ?? throw new JsonException();
        }
        catch (JsonException)
        {
            throw new FormatException("bench.json の書き方がまちがっています。");
        }
        var ok = Uri.TryCreate(config.ServerUrl, UriKind.Absolute, out var url)
            && (url.Scheme == Uri.UriSchemeHttps || (url.Scheme == Uri.UriSchemeHttp && url.IsLoopback));
        if (!ok) throw new FormatException("bench.json の serverUrl に、https:// で始まる基幹システムの URL を入れてください。");
        if (config.StressMinutes is < 1 or > 1440) throw new FormatException("bench.json の stressMinutes は 1〜1440 にしてください。");
        return config;
    }
}
