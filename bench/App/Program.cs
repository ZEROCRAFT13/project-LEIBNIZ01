using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Zerobit.Bench;
using Zerobit.Bench.App;

// 出荷前の自動検査（仕様書 F6）。検査するPCで、USB の SSD から管理者として動かす。使い方は bench/README.md
Console.OutputEncoding = Encoding.UTF8;
var here = AppContext.BaseDirectory;
var version = typeof(Program).Assembly.GetName().Version!.ToString(3);
Console.WriteLine($"出荷前の自動検査 {version}\n");
var checkOnly = args.Contains("--check");
try
{
    return checkOnly ? await CheckAsync() : await RunAsync();
}
catch (Exception e)
{
    Console.WriteLine($"\n止まりました：{e.Message}");
    return 1;
}
finally
{
    if (!checkOnly) Console.WriteLine("\nEnter を押すと閉じます。");
    if (!checkOnly) Console.ReadLine();
}

// --check：基幹システムにつながず、部品・温度・SSD の測定と、PawnIO を入れて消すところだけを試して結果を出す（道具がそろっているかの確認と、CI で使う）
async Task<int> CheckAsync()
{
    var configFile = Path.Combine(here, "bench.json");
    var config = File.Exists(configFile) ? BenchConfig.Parse(await File.ReadAllTextAsync(configFile)) : new BenchConfig();
    var workDir = Directory.CreateTempSubdirectory("zerobit-bench-").FullName;
    var installed = !Tools.PawnIoInstalled && await Tools.InstallPawnIoAsync(Path.Combine(here, config.PawnIo));
    var removed = true;
    List<Result> results;
    try
    {
        using var temperature = new TemperatureRecorder();
        results = await Tools.DiskSpdAsync(Path.Combine(here, config.DiskSpd), workDir);
        results.AddRange(temperature.Log.Results(TemperatureRecorder.Version, Tools.PawnIoInstalled ? null : "温度を読む部品（PawnIO）がありません"));
        Console.WriteLine(new Report(Hardware.Read(), results).ToJson());
    }
    finally
    {
        Directory.Delete(workDir, recursive: true);
        if (installed) removed = await Tools.UninstallPawnIoAsync();
    }
    Console.WriteLine($"Cinebench：{(File.Exists(Path.Combine(here, config.Cinebench)) ? "あります" : "ありません")}");
    Console.WriteLine($"PawnIO：{(!installed ? "入れていません（もう入っているか、ファイルがありません）" : removed ? "入れて、消せました" : "入れましたが、消せませんでした")}");
    return removed && results.All(r => !r.Metric.StartsWith("ssd_", StringComparison.Ordinal) || r.Error is null) ? 0 : 1;
}

async Task<int> RunAsync()
{
    var configFile = Path.Combine(here, "bench.json");
    if (!File.Exists(configFile))
    {
        Console.WriteLine("bench.json がありません。bench.example.json を写して、serverUrl を書いてください。");
        return 1;
    }
    var config = BenchConfig.Parse(await File.ReadAllTextAsync(configFile));
    using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
    var client = new BenchClient(http, config.ServerUrl, version);
    foreach (var file in Directory.GetFiles(here, "unsent-*.json")) await ResendAsync(client, file);

    // 1. どの個体か
    Claimed? unit = null;
    while (unit is null)
    {
        var code = Ask("検品の画面に出ているコードを入れてください（空で終了）：");
        if (code.Length == 0) return 0;
        try
        {
            unit = await client.ClaimAsync(code);
        }
        catch (Exception e) when (e is RefusedException or HttpRequestException or TaskCanceledException)
        {
            Console.WriteLine($"  {e.Message}");
        }
    }
    Console.WriteLine($"\n  管理番号  {unit.MgmtNo}\n  機種      {unit.Name}\n");
    if (!Yes("このPCで合っていますか？"))
    {
        Console.WriteLine("検査を始めずに終わります。正しい個体の画面で、新しいコードを出してください。");
        return 0;
    }

    // 2. 測る
    var workDir = Path.Combine(Path.GetPathRoot(Environment.SystemDirectory)!, "zerobit-bench");
    var logDir = Path.Combine(here, "logs", unit.MgmtNo);
    Directory.CreateDirectory(workDir);
    Directory.CreateDirectory(logDir);
    Tools.KeepAwake(true);
    var installedPawnIo = false;
    Report report;
    try
    {
        Console.WriteLine("\n[1/4] 部品と温度のセンサーを確かめています…");
        var parts = Hardware.Read();
        Console.WriteLine($"  CPU {parts.Cpu ?? "読めません"} ／ GPU {string.Join("、", parts.Gpus)}");
        if (!Tools.PawnIoInstalled) installedPawnIo = await Tools.InstallPawnIoAsync(Path.Combine(here, config.PawnIo));
        var cpuProblem = Tools.PawnIoInstalled ? null : "温度を読む部品（PawnIO）がありません";
        if (cpuProblem is not null) Console.WriteLine($"  {cpuProblem}。CPU の温度は手で入れてください。");

        var results = new List<Result>();
        using (var temperature = new TemperatureRecorder())
        {
            Console.WriteLine("[2/4] SSD の速度を測っています（1分ほど）…");
            results.AddRange(await Tools.DiskSpdAsync(Path.Combine(here, config.DiskSpd), workDir));

            Console.WriteLine("[3/4] Cinebench を動かしています（20分ほど）。使用許諾の画面が出たら、読んで進めてください…");
            var cinebench = Path.Combine(here, config.Cinebench);
            results.Add(await Tools.CinebenchAsync(cinebench, Metric.CinebenchMulti, "g_CinebenchCpuXTest=true", Path.Combine(logDir, "cinebench-multi.txt")));
            results.Add(await Tools.CinebenchAsync(cinebench, Metric.CinebenchSingle, "g_CinebenchCpu1Test=true", Path.Combine(logDir, "cinebench-single.txt")));

            Console.WriteLine("[4/4] 負荷試験");
            results.Add(Stress(config.StressMinutes));
            results.AddRange(temperature.Log.Results(TemperatureRecorder.Version, cpuProblem));
        }
        report = new Report(parts, results);
    }
    finally
    {
        // 3. 片付け（お客様の PC に、検査のソフトと一時ファイルを残さない）
        Tools.KeepAwake(false);
        if (installedPawnIo && !await Tools.UninstallPawnIoAsync()) Console.WriteLine("！ PawnIO が残っています。Windows の「インストールされているアプリ」から消してください。");
        try
        {
            Directory.Delete(workDir, recursive: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Console.WriteLine($"！ {workDir} を消せませんでした。手で消してください：{e.Message}");
        }
    }

    // 4. 送る。送れなければ USB に残し、次に動かしたときに送り直す（鍵は12時間で切れる）
    Console.WriteLine("\n測った結果");
    foreach (var r in report.Results) Console.WriteLine($"  {r.Metric,-18} {(r.Value is { } v ? v.ToString("N1") : $"測れませんでした：{r.Error}")}");
    var json = report.ToJson();
    await File.WriteAllTextAsync(Path.Combine(logDir, "result.json"), json);
    var unsentFile = Path.Combine(here, $"unsent-{unit.MgmtNo}.json");
    await File.WriteAllTextAsync(unsentFile, JsonSerializer.Serialize(new Unsent(unit.Token, unit.MgmtNo, json)));
    Console.WriteLine("\n基幹システムへ送っています…");
    if (!await SendAsync(client, unsentFile, unit.Token, json)) return 1;
    Console.WriteLine("""

        次にすること
          1. 検品の画面で結果を確かめ、合格か不合格かを記録する
          2. 合格したら、Cinebench と負荷試験のソフトが残っていないか確かめる
          3. Windows のライセンス認証を確かめ、Sysprep（OOBE・一般化・シャットダウン）で終わらせる
        """);
    return 0;
}

async Task ResendAsync(BenchClient client, string unsentFile)
{
    Unsent? unsent = null;
    try
    {
        unsent = JsonSerializer.Deserialize<Unsent>(await File.ReadAllTextAsync(unsentFile));
    }
    catch (JsonException)
    {
        // 書いている途中で電源が切れたもの。下で消す（測った結果は logs にも残している）
    }
    if (unsent is null)
    {
        File.Delete(unsentFile);
        return;
    }
    Console.WriteLine($"前に送れなかった結果（{unsent.MgmtNo}）を送っています…");
    await SendAsync(client, unsentFile, unsent.Token, unsent.Json);
    Console.WriteLine();
}

// 送れたか、基幹システムに断られたら、残した鍵を消す
async Task<bool> SendAsync(BenchClient client, string unsentFile, string token, string json)
{
    try
    {
        var warnings = await client.SubmitAsync(token, json);
        File.Delete(unsentFile);
        Console.WriteLine("  送りました。");
        foreach (var w in warnings) Console.WriteLine($"  ！ {w}");
        return true;
    }
    catch (RefusedException e)
    {
        File.Delete(unsentFile);
        Console.WriteLine($"  受け取ってもらえませんでした：{e.Message}\n  検品の画面で新しいコードを出して測り直すか、手で入れてください。");
    }
    catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
    {
        Console.WriteLine($"  送れませんでした：{e.Message}\n  ネットワークを確かめて、12時間以内にもう一度このアプリを動かすと、送り直します。");
    }
    return false;
}

// 負荷試験は、今は手で動かす。アプリは、動かしていた時間と、その間の温度を測る
Result Stress(int minutes)
{
    Console.WriteLine($"  負荷試験のソフトを始めてから Enter を押してください（目安 {minutes}分）。飛ばすときは s と Enter。");
    if ((Console.ReadLine() ?? "").Trim().Equals("s", StringComparison.OrdinalIgnoreCase)) return Result.Failed(Metric.StressMinutes, "飛ばしました");
    var watch = Stopwatch.StartNew();
    Console.WriteLine($"  測っています。{DateTime.Now.AddMinutes(minutes):HH:mm} を過ぎたら、負荷試験を止めて Enter を押してください。");
    Console.ReadLine();
    var ran = Math.Floor(watch.Elapsed.TotalMinutes);
    if (!Yes($"  {ran}分でした。エラーも停止もなく、最後まで動いていましたか？")) return Result.Failed(Metric.StressMinutes, $"{ran}分の途中でエラーか停止がありました");
    return ran >= 1 ? Result.Of(Metric.StressMinutes, ran) : Result.Failed(Metric.StressMinutes, "1分より短い時間でした");
}

string Ask(string text)
{
    Console.Write(text);
    return (Console.ReadLine() ?? "").Trim();
}

bool Yes(string text)
{
    while (true)
    {
        var a = Ask($"{text}（y / n）：").Normalize(NormalizationForm.FormKC).ToLowerInvariant();
        if (a is "y" or "n") return a == "y";
    }
}

internal sealed record Unsent(string Token, string MgmtNo, string Json);
