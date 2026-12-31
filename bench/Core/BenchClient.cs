using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Zerobit.Bench;

public sealed record Claimed(string Token, string MgmtNo, string Name);

/// <summary>基幹システムが断った（直さないと、送り直しても通らない）</summary>
public sealed class RefusedException(string message) : Exception(message);

/// <summary>基幹システムとのやり取り。コードを鍵に替えることと、結果を1回送ることだけ</summary>
public sealed class BenchClient(HttpClient http, string serverUrl, string version)
{
    private readonly Uri _base = new(serverUrl.TrimEnd('/') + "/");

    public async Task<Claimed> ClaimAsync(string code, CancellationToken ct = default)
    {
        var body = JsonSerializer.Serialize(new { code, version }, Report.Json);
        var text = await PostAsync("api/bench/claim", body, null, ct);
        var claimed = JsonSerializer.Deserialize<Claimed>(text, Report.Json);
        return claimed is { Token.Length: > 0, MgmtNo.Length: > 0 } ? claimed : throw new RefusedException("基幹システムの答えが読めません。");
    }

    /// <summary>結果を送る。通信の失敗は間を空けて送り直す（2回届いても、基幹システムは1回分だけを残す）。返すのは部品の食い違い</summary>
    public async Task<IReadOnlyList<string>> SubmitAsync(string token, string reportJson, IReadOnlyList<TimeSpan>? waits = null, CancellationToken ct = default)
    {
        waits ??= [TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(15), TimeSpan.FromSeconds(30)];
        for (var i = 0; ; i++)
        {
            try
            {
                var text = await PostAsync("api/bench/result", reportJson, token, ct);
                using var doc = JsonDocument.Parse(text);
                return [.. doc.RootElement.GetProperty("partWarnings").EnumerateArray().Select(e => e.GetString() ?? "")];
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested && i < waits.Count)
            {
                await Task.Delay(waits[i], ct);
            }
        }
    }

    private async Task<string> PostAsync(string path, string json, string? token, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(_base, path)) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
        if (token is not null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var response = await http.SendAsync(request, ct);
        var text = await response.Content.ReadAsStringAsync(ct);
        if (response.IsSuccessStatusCode) return text;
        // 5xx と 408 は、しばらくすると通ることがある
        if ((int)response.StatusCode >= 500 || response.StatusCode == HttpStatusCode.RequestTimeout) throw new HttpRequestException($"基幹システムが応答しません（{(int)response.StatusCode}）");
        throw new RefusedException(ErrorText(text) ?? $"基幹システムに断られました（{(int)response.StatusCode}）");
    }

    private static string? ErrorText(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.GetProperty("error").GetString();
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return null;
        }
    }
}
