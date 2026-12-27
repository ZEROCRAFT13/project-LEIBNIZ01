// Claude API に送る前の伏せ字と、返事の確かめ方（作ったダミーの文だけ）
import { describe, expect, it } from "vitest";
import { CLAUDE_MODEL, extractJson, looksPersonal, maskForClaude, numbersFromInput, parseClaudeResponse } from "@/lib/ai/claude-calc";

describe("伏せ字", () => {
  it("メール・電話・郵便番号・住所・名前・長い番号・注文番号を伏せる", () => {
    const m = maskForClaude("テスト 太郎様 taro@example.jp 090-1234-5678 〒123-4567 東京都千代田区1-2-3 カード 4111 1111 1111 1111 注文 250-1234567-7654321");
    expect(m.text).toBe("［名前］様 ［メール］ ［電話］ ［郵便番号］ ［住所］ カード ［番号］ 注文 ［注文番号］");
    expect(m).toMatchObject({ masked: true, safe: true });
  });

  it("姓・名・様の間が空いた名前と、様の付かない名前の欄も伏せる。金額と前の行は残す", () => {
    for (const t of ["山田 太郎 様", "山田　太郎　様", "山田太郎 様", "お届け先：山田 太郎", "■お名前：山田　太郎"]) {
      const m = maskForClaude(`数量 2\n${t}\n合計 1,000円`);
      expect(m.safe).toBe(true);
      expect(m.text).not.toMatch(/山田|太郎/);
      expect(m.text).toMatch(/^数量 2\n[^\n]*［名前］[^\n]*\n合計 1,000円$/);
    }
    expect(maskForClaude("合計 1,000円 山田 様").text).toBe("合計 1,000円 ［名前］様");
    expect(maskForClaude("、様々な商品")).toMatchObject({ masked: false, safe: true });
  });

  it("広告の数字や「仕様」「同様」はそのまま。何も伏せなければ masked は false", () => {
    const s = '{"campaign":"ゲーミングPC オート","cost14":12000,"acos14":10.3,"term":"同様の仕様のpc"}';
    expect(maskForClaude(s)).toEqual({ text: s, masked: false, safe: true });
  });

  it("伏せきれないもの（名前のない「様」など）が残れば送らない", () => {
    expect(maskForClaude("様 よろしくお願いします").safe).toBe(false);
    expect(looksPersonal("［名前］様")).toBe(false);
  });
});

describe("返事の読み方", () => {
  it("モデルは版まで固定した ID", () => {
    expect(CLAUDE_MODEL).toBe("claude-sonnet-5-5");
  });
  it("文字と出力のトークン数を取り出す。JSON は ``` で囲まれていても読む", () => {
    expect(parseClaudeResponse({ content: [{ type: "text", text: '```json\n{"a":1}\n```' }], usage: { output_tokens: 12 } })).toMatchObject({ outputTokens: 12 });
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('前置き {"notes":[]}')).toEqual({ notes: [] });
    expect(extractJson("JSON ではない")).toBeNull();
    expect(parseClaudeResponse({ content: [] })).toBeNull();
  });
  it("AI の文に入力にない数字があれば使わない（コンマ・全角は同じ数字として見る）", () => {
    const input = '{"cost14":12000,"acos14":10.3}';
    expect(numbersFromInput("14日の広告費は12,000円、ACOS １０.３%", input)).toBe(true);
    expect(numbersFromInput("予算を15,000円にすると…", input)).toBe(false);
  });
});
