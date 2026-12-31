// 修理の状態と、進められる操作の決まり（DB・通信なし。仕様書 F3・F4）
//   状態を進めるのは人かお客様の操作だけ。有償は、お客様の同意と入金の確認がそろうまで修理を始められない

export type RepairStatus = "received" | "awaiting_arrival" | "diagnosing" | "awaiting_reply" | "waiting_parts" | "repairing" | "inspecting" | "returned" | "cancelled";
export type Coverage = "warranty" | "paid" | "goodwill";
export type RepairStep = "accept" | "arrive" | "estimate" | "agree" | "decline" | "payment" | "start" | "waitParts" | "finish" | "rework" | "ship" | "cancel";

/** お客様が選ぶ症状。くわしい様子は、製品のページの会話に書いてもらう（個人情報の区画に置く） */
export const SYMPTOMS = ["電源が入らない", "画面が映らない", "途中で電源が切れる・再起動する", "動作が重い・固まる", "異音・発熱", "ネットや周辺機器につながらない", "破損・へこみ", "その他"] as const;

/** この日数、返事や到着がなければ ToDo で知らせる */
export const STALL_DAYS = 10;

export type RepairState = { status: RepairStatus; coverage: Coverage | null; approved: boolean; declined: boolean; paid: boolean };

/** いま進められる操作 */
export function repairSteps(r: RepairState): RepairStep[] {
  switch (r.status) {
    case "received":
      return ["accept", "cancel"];
    case "awaiting_arrival":
      return ["arrive", "cancel"];
    case "diagnosing":
      return ["start", "estimate"];
    case "awaiting_reply":
      if (!r.approved) return ["agree", "decline", "estimate"];
      return r.paid ? ["start"] : ["payment"];
    case "waiting_parts":
      return ["start"];
    case "repairing":
      return ["finish", "waitParts"];
    case "inspecting":
      return r.declined ? ["ship"] : ["ship", "rework"];
    default:
      return [];
  }
}

/** お客様のページに出す、いまの様子と次にすること */
export function customerStatus(r: RepairState): { title: string; next: string } {
  switch (r.status) {
    case "received":
      return { title: "お申し込みを受けました", next: "内容を確かめて、送り方をご案内します。ご案内があるまで、製品は送らずにお待ちください。" };
    case "awaiting_arrival":
      return { title: "製品の到着を待っています", next: "下のご案内のとおりに、製品をお送りください。" };
    case "diagnosing":
      return { title: "製品が届きました", next: "原因を調べています。" };
    case "awaiting_reply":
      if (!r.approved) return { title: "お見積もりをご確認ください", next: "内容をご確認のうえ、修理するかどうかをお選びください。" };
      return r.paid ? { title: "ご入金を確かめました", next: "これから修理を始めます。" } : { title: "お振り込みをお待ちしています", next: "ご入金を確かめてから、修理を始めます。" };
    case "waiting_parts":
      return { title: "部品を待っています", next: "交換する部品が届きしだい、修理を進めます。" };
    case "repairing":
      return { title: "修理しています", next: "終わったら、動作を確かめてお返しします。" };
    case "inspecting":
      return { title: "お返しの準備をしています", next: r.declined ? "修理をせずに、お返しします。" : "修理のあとの動作を確かめています。" };
    case "returned":
      return { title: "お返ししました", next: "届きましたら、動作をお確かめください。" };
    case "cancelled":
      return { title: "お申し込みを取り消しました", next: "もう一度修理をご希望のときは、あらためてお申し込みください。" };
  }
}

/** 状況が変わったことだけを知らせるメール（金額・住所・送り状番号は入れない。人がボタンを押したときだけ送る） */
export function repairNotice(brand: string, url: string, title: string): { subject: string; body: string } {
  return {
    subject: `【${brand}】修理の状況のお知らせ`,
    body: [`${brand} の製品の修理について、お知らせします。`, "", `いまの状況：${title}`, "", "くわしい内容は、次のページでご確認ください。", url, "", "このメールに返信していただいても、お答えできないことがあります。ご質問は、同じページからお送りください。"].join("\n"),
  };
}

/** 見積の金額（税込・円の整数）。だめなら null */
export function parseAmount(raw: unknown): number | null {
  const t = String(raw ?? "").normalize("NFKC").replace(/[,¥\\\s円]/g, "");
  const n = /^\d{1,7}$/.test(t) ? Number(t) : 0;
  return n > 0 ? n : null;
}

/** 文章の欄。空・長すぎは null */
export function parseText(raw: unknown, max: number): string | null {
  const t = typeof raw === "string" ? raw.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  return t && t.length <= max ? t : null;
}
