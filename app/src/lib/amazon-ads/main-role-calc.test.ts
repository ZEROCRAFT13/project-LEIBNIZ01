import { describe, expect, it } from "vitest";
import { hasMainWord, mainGroupListings, type SkuRole } from "@/lib/amazon-ads/policy-calc";

const l = (listingId: number, role: SkuRole) => ({ listingId, role });
const run = (ls: { listingId: number; role: SkuRole }[], groups: number[][]) => mainGroupListings(ls, groups.map((listingIds) => ({ listingIds }))).map((x) => x.listingId);

describe("hasMainWord", () => {
  it.each([["主力商品20270101", true], ["MEI 主力", true], ["MEI 2027", false], ["", false]])("%s → %s", (n, v) => expect(hasMainWord(n)).toBe(v));
});

describe("mainGroupListings", () => {
  it("広告グループを分けていなければ、全部入れる", () => expect(run([l(1, "main"), l(2, "normal"), l(3, "spec_only")], [])).toEqual([1, 2, 3]));
  it("主力がなければ、スペック指名だけを外す", () => expect(run([l(1, "normal"), l(2, "spec_only")], [[1, 2]])).toEqual([1]));
  it("主力があれば、主力だけにする", () => expect(run([l(1, "main"), l(2, "normal")], [[1], [2]])).toEqual([1]));
  it("ほかの広告グループに入っていない出品は、広告が出なくなるので残す", () => expect(run([l(1, "main"), l(2, "normal"), l(3, "normal")], [[1, 2]])).toEqual([1, 3]));
});
