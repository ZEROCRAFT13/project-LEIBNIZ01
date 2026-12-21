// JAN・EAN・UPC の形か（DB なし。番号は作ったダミーとチェックデジットの計算例）
import { describe, expect, it } from "vitest";
import { isGtinLike } from "@/lib/codes";

describe("JAN の形", () => {
  it("8・12・13・14桁の数字で、チェックデジットが合うもの", () => {
    expect(isGtinLike("4710562742749")).toBe(true); // 箱の EAN-13 の例
    expect(isGtinLike("4710562742748")).toBe(false); // チェックデジットちがい
    expect(isGtinLike("49123456")).toBe(true); // 8桁（短縮 JAN）
    expect(isGtinLike("49123457")).toBe(false);
    expect(isGtinLike("192876826928")).toBe(true); // UPC-A（12桁）
    expect(isGtinLike("86C31L7904056")).toBe(false); // 英字の入ったシリアル
    expect(isGtinLike("12345")).toBe(false);
  });
});
