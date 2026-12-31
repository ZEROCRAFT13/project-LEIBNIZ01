// 注文の進み具合（仕様書 F16）。個体の状態と検品の記録から決める（DB を使わない）。
//   ・お客様に見せる段階は後ろに戻さない：検品で直しになって組立に戻っても「検査中」のまま、
//     ソフトウェアの検査まで通っていれば「最終検査・梱包中」のまま。社内の画面には、今の状態も並べて出す

export const STAGES = ["confirmed", "allocated", "assembling", "testing", "finishing", "shipped"] as const;
export type Stage = (typeof STAGES)[number];

export const stageLabel: Record<Stage, string> = {
  confirmed: "ご注文の確定",
  allocated: "パーツの引き当て完了",
  assembling: "組立中",
  testing: "検査中",
  finishing: "最終検査・梱包中",
  shipped: "発送済み",
};

/** 1台の段階。引き当てた個体がなければ unitStatus は null */
export function stageOf(u: { unitStatus: string | null; inspected: boolean; softwarePassed: boolean; shipped: boolean }): Stage {
  if (u.shipped) return "shipped";
  if (u.unitStatus === null) return "confirmed";
  if (u.unitStatus === "ready" || u.softwarePassed) return "finishing";
  if (u.unitStatus === "inspecting" || u.inspected) return "testing";
  return u.unitStatus === "assembling" ? "assembling" : "allocated";
}

export type SlotNeed = { slot: string; qty: number; models: { id: number; name: string; free: number }[] };

/** 枠ごとに、確保する型番を決める（使ってよい在庫がいちばん多いもの）。足りない枠は missing に入れる */
export function planHolds(slots: SlotNeed[]): { holds: { slot: string; modelId: number; qty: number }[]; missing: string[] } {
  const used = new Map<number, number>();
  const holds: { slot: string; modelId: number; qty: number }[] = [];
  const missing: string[] = [];
  for (const s of slots.filter((x) => x.qty > 0)) {
    const left = (m: { id: number; free: number }) => m.free - (used.get(m.id) ?? 0);
    const best = [...s.models].sort((a, b) => left(b) - left(a) || a.id - b.id)[0];
    if (!best || left(best) < s.qty) missing.push(s.slot);
    else {
      holds.push({ slot: s.slot, modelId: best.id, qty: s.qty });
      used.set(best.id, (used.get(best.id) ?? 0) + s.qty);
    }
  }
  return { holds, missing };
}
