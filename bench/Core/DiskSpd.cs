using System.Globalization;
using System.Xml.Linq;

namespace Zerobit.Bench;

/// <summary>DiskSpd（Microsoft、MIT）の動かし方と、XML の結果の読み方</summary>
public static class DiskSpd
{
    public sealed record Test(string Metric, string Arguments, string Conditions);

    private const int Seconds = 10;
    public const long FileBytes = 1L << 30;

    /// <summary>キャッシュを使わず（-Sh）、書き込みは乱数のデータ（-Z1M）。温まるまでの2秒は数えない（-W2）</summary>
    public static readonly IReadOnlyList<Test> Tests =
    [
        new(Metric.SsdSeqRead, Args("-b1M -o8 -w0"), $"1MiB・キュー8・{Seconds}秒"),
        new(Metric.SsdSeqWrite, Args("-b1M -o8 -w100"), $"1MiB・キュー8・{Seconds}秒"),
        new(Metric.SsdRndRead, Args("-b4K -r4K -o1 -w0"), $"4KiB・キュー1・{Seconds}秒"),
        new(Metric.SsdRndWrite, Args("-b4K -r4K -o1 -w100"), $"4KiB・キュー1・{Seconds}秒"),
    ];

    private static string Args(string test) => $"{test} -t1 -d{Seconds} -W2 -C0 -Sh -Z1M -c1G -Rxml";

    public static Result Parse(Test test, string xml)
    {
        try
        {
            var root = XDocument.Parse(xml.Trim()).Root!;
            var span = root.Element("TimeSpan") ?? throw new FormatException(root.Descendants("Error").FirstOrDefault()?.Value.Trim() ?? "結果がありません");
            var seconds = double.Parse(span.Element("TestTimeSeconds")!.Value, CultureInfo.InvariantCulture);
            var write = test.Metric is Metric.SsdSeqWrite or Metric.SsdRndWrite;
            var bytes = span.Elements("Thread").Elements("Target").Sum(t => long.Parse(t.Element(write ? "WriteBytes" : "ReadBytes")!.Value, CultureInfo.InvariantCulture));
            var version = root.Element("System")?.Element("Tool")?.Element("Version")?.Value;
            return seconds > 0
                ? Result.Of(test.Metric, bytes / seconds / 1_000_000, version is null ? "DiskSpd" : $"DiskSpd {version}", test.Conditions)
                : Result.Failed(test.Metric, "DiskSpd の測定時間が 0 でした");
        }
        catch (Exception e) when (e is System.Xml.XmlException or FormatException or NullReferenceException or OverflowException)
        {
            return Result.Failed(test.Metric, $"DiskSpd の結果を読めません：{(e is FormatException ? e.Message : "形がちがいます")}");
        }
    }
}
