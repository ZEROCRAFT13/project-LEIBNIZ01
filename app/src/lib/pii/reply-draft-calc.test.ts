// 返信の下書き（ローカルLLM）に渡す文と、答えの確かめ方（DB・通信なし。文面は作ったダミー）
import { describe, expect, it } from "vitest";
import { buildDraftInput, parseDraftOutput, REPLY_DRAFT_PROMPT } from "./reply-draft-calc";

const base = {
  channel: "amazon" as const,
  subject: "注文 250-1100223-0000077 について",
  messages: [{ direction: "in" as const, at: new Date("2026-12-15T03:00:00Z"), text: "昨日届いたPCの電源が入りません。" }],
  unit: { mgmtNo: "ZB-2609-0118", skuName: "ゲーミングPC RTX 5060", status: "shipped", warrantyStart: "2026-01-10", warrantyEnd: "2027-01-10" },
  order: { orderNo: "250-1100223-0000077", isFba: true, orderedAt: new Date("2026-01-08T03:00:00Z"), deliveredAt: new Date("2026-01-12T03:00:00Z") },
};

describe("返信の下書きに渡す文", () => {
  it("保証の期限は計算済みの値を書き、期間内かも書く。分からなければ、分からないと書く", () => {
    const unknown = buildDraftInput({ ...base, unit: { ...base.unit, warrantyStart: null, warrantyEnd: null } }, "2026-12-16");
    expect(unknown).toContain("保証の期限は分からない");
    expect(unknown).not.toContain("お客様への発送日");
    const t = buildDraftInput(base, "2026-12-16");
    expect(t).toContain("お客様への発送日 2026-01-10");
    expect(t).toContain("保証の期限 2027-01-10（保証期間内）");
    expect(t).toContain("管理番号 ZB-2609-0118");
    expect(t).toContain("注文番号 250-1100223-0000077、Amazon から発送、注文日 2026-01-08、配達日 2026-01-12");
    expect(t).toContain("Amazon の購入者とのメッセージ");
    expect(t).toContain("[お客様 2026-12-15]\n昨日届いたPCの電源が入りません。");
    expect(buildDraftInput(base, "2027-02-01")).toContain("（保証期間外）");
  });
  it("個体が見つからないときは、管理番号が分からないと書く。メールは Amazon の決まりを書かない", () => {
    const t = buildDraftInput({ ...base, channel: "gmail", unit: null, order: null }, "2026-12-16");
    expect(t).toContain("個体：見つかっていない（管理番号が分からない）");
    expect(t).toContain("チャネル：メール");
    expect(t).not.toContain("注文番号");
  });
  it("長いやり取りは古いものから省く（新しいものは残す）", () => {
    const messages = Array.from({ length: 12 }, (_, i) => ({ direction: (i % 2 ? "out" : "in") as "in" | "out", at: new Date(Date.UTC(2026, 11, 1 + i)), text: `${i}番目：${"あ".repeat(1400)}` }));
    const t = buildDraftInput({ ...base, messages }, "2026-12-16");
    expect(t).toContain("古いものは省いた");
    expect(t).toContain("11番目");
    expect(t).not.toMatch(/\n0番目：/);
    expect(t.length).toBeLessThan(8000);
  });
  it("答えは reply だけ。空・長すぎる・形のちがうものは使わない", () => {
    expect(parseDraftOutput({ reply: "お客様\\n\\nお問い合わせいただき、ありがとうございます。" })).toBe("お客様\n\nお問い合わせいただき、ありがとうございます。");
    expect(parseDraftOutput({ reply: "  " })).toBeNull();
    expect(parseDraftOutput({ reply: "あ".repeat(2001) })).toBeNull();
    expect(parseDraftOutput({ text: "x" })).toBeNull();
    expect(parseDraftOutput(null)).toBeNull();
  });
  it("プロンプトに、約束・計算・URL をしないことを書いてある", () => {
    expect(REPLY_DRAFT_PROMPT.body).toContain("返金・交換・無償修理・値引き・送料の負担を約束しない");
    expect(REPLY_DRAFT_PROMPT.body).toContain("自分で計算したり");
    expect(REPLY_DRAFT_PROMPT.body).toContain("URL・メールアドレス・電話番号");
  });
});
