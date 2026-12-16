// ブランドごとの表示（環境ごとの設定）
import { describe, expect, it } from "vitest";
import { brandAscii, brandHasDefaultLogo, brandName } from "@/lib/brand";

describe("ブランドの表示", () => {
  it("名前：空・長すぎるときは ZERO-BIT。制御文字は落とす", () => {
    expect(brandName({})).toBe("ZERO-BIT");
    expect(brandName({ ZB_BRAND_NAME: "  " })).toBe("ZERO-BIT");
    expect(brandName({ ZB_BRAND_NAME: "ダミーブランド" })).toBe("ダミーブランド");
    expect(brandName({ ZB_BRAND_NAME: "DUMMY\nPC" })).toBe("DUMMYPC");
    expect(brandName({ ZB_BRAND_NAME: "x".repeat(31) })).toBe("ZERO-BIT");
  });

  it("英数字の名前：使えない文字は - にし、残らなければ ZERO-BIT", () => {
    expect(brandAscii({ ZB_BRAND_NAME: "DUMMY PC" })).toBe("DUMMY-PC");
    expect(brandAscii({ ZB_BRAND_NAME: "ダミー" })).toBe("ZERO-BIT");
    expect(brandAscii({})).toBe("ZERO-BIT");
  });

  it("既定のロゴ：none のときだけ使わない", () => {
    expect(brandHasDefaultLogo({})).toBe(true);
    expect(brandHasDefaultLogo({ ZB_BRAND_LOGO: "none" })).toBe(false);
    expect(brandHasDefaultLogo({ ZB_BRAND_LOGO: " NONE " })).toBe(false);
  });
});
