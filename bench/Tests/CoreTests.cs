using System.Net;
using Xunit;

namespace Zerobit.Bench.Tests;

public class CoreTests
{
    private static readonly TimeSpan[] NoWait = [TimeSpan.Zero, TimeSpan.Zero];

    private sealed class Fake(params Func<HttpRequestMessage, string, HttpResponseMessage>[] answers) : HttpMessageHandler
    {
        public List<(string Url, string? Auth, string Body)> Calls { get; } = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var body = await request.Content!.ReadAsStringAsync(ct);
            Calls.Add((request.RequestUri!.ToString(), request.Headers.Authorization?.ToString(), body));
            return answers[Math.Min(Calls.Count, answers.Length) - 1](request, body);
        }
    }

    private static Func<HttpRequestMessage, string, HttpResponseMessage> Answer(HttpStatusCode status, string body) => (_, _) => new(status) { Content = new StringContent(body) };
    private static BenchClient Client(Fake fake) => new(new HttpClient(fake), "https://zb.example/", "1.0.0");

    // ---- 送る形（app/src/lib/bench-contract.test.ts が、同じファイルを基幹システムの側で読めるか確かめる） ----

    [Fact]
    public void ReportJsonMatchesTheSample()
    {
        var report = new Report(
            new Parts("AMD Ryzen 7 9700X 8-Core Processor", ["NVIDIA GeForce RTX 5070"], [new Disk("NVMe SSD 1TB", "S7X1ABC12345")]),
            [Result.Of(Metric.CpuMaxC, 81.5, "LibreHardwareMonitor 0.9.6"), Result.Failed(Metric.GpuMaxC, "読めませんでした"), Result.Of(Metric.SsdSeqRead, 7012.4, "DiskSpd 2.2", "1MiB・キュー8・10秒")]);
        Assert.Equal(File.ReadAllText("report.sample.json").Trim(), report.ToJson());
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(double.NaN)]
    public void ZeroOrBrokenValueBecomesAReason(double value)
    {
        var r = Result.Of(Metric.CpuMaxC, value);
        Assert.Null(r.Value);
        Assert.NotNull(r.Error);
    }

    [Fact]
    public void LongReasonIsCut() => Assert.Equal(200, Result.Failed(Metric.CpuMaxC, new string('x', 500)).Error!.Length);

    // ---- 設定 ----

    [Fact]
    public void ConfigHasDefaults() => Assert.Equal(60, BenchConfig.Parse("""{"serverUrl":"https://zb.example"}""").StressMinutes);

    [Theory]
    [InlineData("{}")]
    [InlineData("x")]
    [InlineData("""{"serverUrl":"http://zb.example"}""")]
    [InlineData("""{"serverUrl":"https://zb.example","stressMinutes":0}""")]
    public void BadConfigIsRefused(string json) => Assert.Throws<FormatException>(() => BenchConfig.Parse(json));

    // ---- 基幹システムとのやり取り ----

    [Fact]
    public async Task ClaimReturnsTheUnit()
    {
        var fake = new Fake(Answer(HttpStatusCode.OK, """{"token":"zbb_x","mgmtNo":"ZB-2612-0001","name":"PC"}"""));
        Assert.Equal(new Claimed("zbb_x", "ZB-2612-0001", "PC"), await Client(fake).ClaimAsync("ABCD-2345"));
        Assert.Equal(("https://zb.example/api/bench/claim", null, """{"code":"ABCD-2345","version":"1.0.0"}"""), fake.Calls[0]);
    }

    [Fact]
    public async Task RefusalShowsTheServerMessageAndIsNotRetried()
    {
        var fake = new Fake(Answer(HttpStatusCode.Conflict, """{"error":"取り消されました"}"""));
        var e = await Assert.ThrowsAsync<RefusedException>(() => Client(fake).SubmitAsync("zbb_x", "{}", NoWait));
        Assert.Equal("取り消されました", e.Message);
        Assert.Single(fake.Calls);
    }

    [Fact]
    public async Task SubmitRetriesWhenTheServerIsDown()
    {
        var fake = new Fake(Answer(HttpStatusCode.BadGateway, ""), (_, _) => throw new HttpRequestException("切れた"), Answer(HttpStatusCode.OK, """{"partWarnings":["CPU"]}"""));
        Assert.Equal(["CPU"], await Client(fake).SubmitAsync("zbb_x", "{}", NoWait));
        Assert.Equal(3, fake.Calls.Count);
        Assert.All(fake.Calls, c => Assert.Equal("Bearer zbb_x", c.Auth));
    }

    [Fact]
    public async Task SubmitGivesUpAfterTheRetries()
    {
        var fake = new Fake(Answer(HttpStatusCode.BadGateway, ""));
        await Assert.ThrowsAsync<HttpRequestException>(() => Client(fake).SubmitAsync("zbb_x", "{}", NoWait));
        Assert.Equal(3, fake.Calls.Count);
    }

    // ---- DiskSpd（要素の名前は、公開されているソースの XmlResultParser.cpp に合わせた） ----

    private static string DiskXml(string seconds, long read, long write) =>
        $"<Results>\n<System><Tool><Version>2.2.0</Version></Tool></System>\n<TimeSpan><TestTimeSeconds>{seconds}</TestTimeSeconds>"
        + $"<Thread><Id>0</Id><Target><Path>t</Path><ReadBytes>{read}</ReadBytes><WriteBytes>{write}</WriteBytes></Target></Thread></TimeSpan></Results>\n";

    [Fact]
    public void DiskSpdSpeedIsBytesPerSecond()
    {
        var read = DiskSpd.Parse(DiskSpd.Tests[0], DiskXml("10.00", 70_000_000_000, 5));
        Assert.Equal((7000, "DiskSpd 2.2.0"), (read.Value, read.ToolVersion));
        Assert.Equal(600, DiskSpd.Parse(DiskSpd.Tests[1], DiskXml("10.00", 5, 6_000_000_000)).Value);
    }

    [Theory]
    [InlineData("")]
    [InlineData("Error opening file")]
    [InlineData("<Results><TimeSpan></TimeSpan></Results>")]
    [InlineData("<Results><TimeSpan><TestTimeSeconds>0.00</TestTimeSeconds></TimeSpan></Results>")]
    public void BrokenDiskSpdOutputBecomesAReason(string xml) => Assert.NotNull(DiskSpd.Parse(DiskSpd.Tests[0], xml).Error);

    // ---- Cinebench ----

    [Fact]
    public void CinebenchUsesTheLastScore()
    {
        var r = Cinebench.Parse(Metric.CinebenchMulti, "Rendering\r\nCB 1100.10 (0.00)\r\nCB 1234.56 (0.00)\r\n", "2026.0");
        Assert.Equal((1234.56, "Cinebench 2026.0"), (r.Value, r.ToolVersion));
    }

    [Theory]
    [InlineData("")]
    [InlineData("ABCB 12")]
    public void NoScoreBecomesAReason(string output) => Assert.NotNull(Cinebench.Parse(Metric.CinebenchMulti, output, null).Error);

    // ---- 温度 ----

    [Fact]
    public void KeepsTheHighestOfTheRightSensors()
    {
        var log = new TemperatureLog();
        log.Add([new("Cpu", "Core (Tctl/Tdie)", 80), new("Cpu", "CCD1 (Tdie)", 85), new("GpuNvidia", "GPU Core", 70), new("GpuNvidia", "GPU Hot Spot", 95)]);
        log.Add([new("Cpu", "Core (Tctl/Tdie)", 60), new("GpuNvidia", "GPU Core", 72), new("GpuAmd", "GPU Core", null)]);
        Assert.Equal([80, 72], log.Results("x").Select(r => r.Value));
    }

    [Fact]
    public void IntelDistanceToTjMaxIsNotATemperature()
    {
        var log = new TemperatureLog();
        log.Add([new("Cpu", "P-Core #1 Distance to TjMax", 70), new("Cpu", "CPU Package", 55)]);
        Assert.Equal(55, log.Results(null)[0].Value);
    }

    [Fact]
    public void UnreadableSensorsBecomeReasons()
    {
        var log = new TemperatureLog();
        log.Add([new("Cpu", "CPU Package", 0), new("Cpu", "Core Max", 300)]);
        log.Add([]);
        Assert.Equal(["PawnIO がありません", "GPU の温度のセンサーがないか、読めませんでした"], log.Results(null, "PawnIO がありません").Select(r => r.Error));
    }
}
