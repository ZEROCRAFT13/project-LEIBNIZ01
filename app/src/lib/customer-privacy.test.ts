// お客様に見せる名前と、個人情報の取り扱いの文面（作ったダミーの会社）
import { describe, expect, it } from "vitest";
import { customerBrandName } from "@/lib/brand";
import { privacyText } from "@/lib/customer-privacy";
import { SESSION_DAYS } from "@/lib/pii/customer-login-calc";

const all = (t: ReturnType<typeof privacyText>) => JSON.stringify(t);

describe("お客様に見せる名前", () => {
  it("社内の名前（ZERO-BIT・LUX GAMING）は出さない", () => {
    expect(customerBrandName({})).toBe("Zero-Craft");
    expect(customerBrandName({ ZB_BRAND_NAME: "LUX GAMING" })).toBe("LUXARC");
    expect(customerBrandName({ ZB_BRAND_NAME: "ダミーブランド" })).toBe("ダミーブランド");
  });
});

describe("個人情報の取り扱い", () => {
  const operator = { name: "テスト商会", representative: "代表 テスト 太郎" };
  it("Zero-Craft は、運営する人の名前を載せない（入っていても出さない）", () => {
    const t = privacyText("Zero-Craft", operator);
    expect(t?.sections).toHaveLength(7);
    expect(all(t)).toContain("個人情報取扱事業者の氏名および住所については、ご本人からの求めに応じて");
    expect(all(t)).not.toContain("テスト");
  });
  it("ほかのブランドは、運営会社と代表者を載せる。そろうまでは出さない", () => {
    const t = privacyText("LUXARC", operator);
    expect(t?.intro).toContain("LUXARCを運営するテスト商会（以下「当社」といいます。）");
    expect(t?.sections[6].body).toEqual(expect.arrayContaining(["ブランド名　LUXARC", "運営会社　テスト商会", "代表 テスト 太郎"]));
    expect(privacyText("LUXARC", null)).toBeNull();
    expect(privacyText("LUXARC", { name: "テスト商会", representative: null })).toBeNull();
  });
  it("頼まれれば消す、とは書かない（代表の決定。頼まれたときは例外として対応する）", () => {
    for (const b of ["Zero-Craft", "LUXARC"]) {
      expect(JSON.stringify(privacyText(b, operator)?.sections[5])).not.toContain("削除");
      expect(all(privacyText(b, operator))).toContain("保管期間を経過した後は、速やかに削除"); // 期間が過ぎた分の約束は残す
    }
  });
  it("修理で預かる返送先と、お問い合わせの内容を書いてある", () => {
    for (const b of ["Zero-Craft", "LUXARC"]) {
      expect(all(privacyText(b, operator))).toContain("お名前・ご住所・お電話番号（修理のお申し込み時のみ）");
      expect(all(privacyText(b, operator))).toContain("お問い合わせおよび修理のお申し込みの内容");
    }
  });
  it("Cookie の日数は、実際の日数と同じ", () => {
    for (const b of ["Zero-Craft", "LUXARC"]) expect(all(privacyText(b, operator))).toContain(`Cookieの有効期間は${SESSION_DAYS}日間`);
  });
});
