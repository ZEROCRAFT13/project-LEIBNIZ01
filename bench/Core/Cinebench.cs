using System.Globalization;
using System.Text.RegularExpressions;

namespace Zerobit.Bench;

/// <summary>Cinebench のコマンドの出力から点数を読む。「CB 1234.56 (0.00)」の行の、最後のものを使う</summary>
public static partial class Cinebench
{
    [GeneratedRegex(@"^\s*CB\s+(\d+(?:\.\d+)?)\b", RegexOptions.Multiline)]
    private static partial Regex Score();

    public static Result Parse(string metric, string output, string? version)
    {
        var m = Score().Matches(output);
        return m.Count == 0
            ? Result.Failed(metric, "Cinebench の点数を読めませんでした")
            : Result.Of(metric, double.Parse(m[^1].Groups[1].Value, CultureInfo.InvariantCulture), string.IsNullOrWhiteSpace(version) ? "Cinebench" : $"Cinebench {version}");
    }
}
