import { describe, expect, it } from "vitest";
import { planHolds, stageOf } from "@/lib/progress-calc";

describe("段階", () => {
  const s = (unitStatus: string | null, inspected = false, softwarePassed = false, shipped = false) => stageOf({ unitStatus, inspected, softwarePassed, shipped });
  it("個体の状態から決まる", () => {
    expect([s(null), s("planned"), s("assembling"), s("inspecting"), s("inspecting", true, true), s("ready", true, true), s("shipped", true, true, true)]).toEqual([
      "confirmed", "allocated", "assembling", "testing", "finishing", "finishing", "shipped",
    ]);
  });
  it("検品で直しになって組立に戻っても、後ろに戻さない", () => {
    expect(s("assembling", true)).toBe("testing");
    expect(s("assembling", true, true)).toBe("finishing");
  });
});

describe("部品の確保", () => {
  const m = (id: number, free: number) => ({ id, name: `M${id}`, free });
  it("在庫の多い型番を選び、同じ型番を2つの枠で二重に数えない", () => {
    expect(planHolds([{ slot: "SSD", qty: 1, models: [m(1, 1), m(2, 3)] }, { slot: "MEMORY", qty: 2, models: [m(3, 2)] }])).toEqual({
      holds: [{ slot: "SSD", modelId: 2, qty: 1 }, { slot: "MEMORY", modelId: 3, qty: 2 }], missing: [],
    });
    expect(planHolds([{ slot: "SSD", qty: 1, models: [m(1, 1)] }, { slot: "SSD2", qty: 1, models: [m(1, 1)] }]).missing).toEqual(["SSD2"]);
  });
  it("足りない枠は確保しない。もう付いている枠（残り0）は見ない", () => {
    expect(planHolds([{ slot: "GPU", qty: 1, models: [m(1, 0)] }, { slot: "CASE", qty: 0, models: [] }])).toEqual({ holds: [], missing: ["GPU"] });
  });
});
