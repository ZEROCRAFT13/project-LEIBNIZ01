import { describe, expect, it } from "vitest";
import { oneMonthLater, parseOrderNo, registrationDeadline } from "@/lib/registration-calc";

describe("製品登録の決め方", () => {
  it("注文番号は、全角・空白・ハイフンなしでも読む", () => {
    for (const s of ["503-0000000-0000001", " 503-0000000-0000001 ", "50300000000000001", "５０３−００００００0ー0000001"]) expect(parseOrderNo(s)).toBe("503-0000000-0000001");
    for (const s of ["", "503-000000-0000001", "5030000000000000１2", "abc", null, 503]) expect(parseOrderNo(s)).toBeNull();
  });
  it("1か月後。同じ日がなければ月末、年もまたぐ", () => {
    expect(["2027-01-12", "2027-01-31", "2028-01-31", "2026-12-31", "2027-02-28"].map(oneMonthLater)).toEqual(["2027-02-12", "2027-02-28", "2028-02-29", "2027-01-31", "2027-03-28"]);
  });
  it("期限は出荷日から1か月。受付を始める前の出荷は、始めた日から1か月", () => {
    expect(registrationDeadline("2027-01-12", "2027-01-05")).toBe("2027-02-12");
    expect(registrationDeadline("2027-01-05", "2027-01-05")).toBe("2027-02-05");
    expect(registrationDeadline("2026-09-24", "2027-01-05")).toBe("2027-02-05");
    expect(registrationDeadline("2027-01-04", "2027-01-05")).toBe("2027-02-05");
  });
});
