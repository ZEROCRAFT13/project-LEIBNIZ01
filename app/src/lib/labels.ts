// DBの値（英語のコード）を画面の日本語にする

export const unitStatusLabel: Record<string, string> = {
  planned: "組立予定",
  assembling: "組立中",
  inspecting: "検品待ち",
  ready: "出荷待ち",
  inbound_to_fba: "FBAへ輸送中",
  at_fba: "FBA在庫",
  shipped: "出荷済み",
  returned: "返品",
  in_repair: "修理中",
  scrapped: "廃棄",
};

export const slotLabel: Record<string, string> = {
  CPU: "CPU",
  GPU: "GPU",
  MB: "マザーボード",
  MEMORY: "メモリ",
  SSD: "SSD",
  PSU: "電源",
  COOLER: "CPUクーラー",
  CASE: "ケース",
  OS: "OS",
  FAN: "ケースファン",
  EXTRA: "追加部品（自由枠）",
};

export const channelLabel: Record<string, string> = {
  amazon: "Amazon",
  direct: "直販",
  marketplace: "フリマ・中古",
  corporate: "法人",
  other: "その他",
};

export const linkMethodLabel: Record<string, string> = {
  shipping: "出荷時に紐づけ",
  product_registration: "製品登録で紐づけ",
  support: "問い合わせで紐づけ",
  manual: "手入力で紐づけ",
};

export const partStatusLabel: Record<string, string> = {
  in_stock: "在庫",
  installed: "取付済み",
  in_rma: "RMA中",
  scrapped: "廃棄",
  sold: "売却",
  transferred: "振替済み",
};

export const repairCoverageLabel: Record<string, string> = {
  warranty: "保証内（無償）",
  paid: "有償",
  goodwill: "無償対応",
};

export const repairStatusLabel: Record<string, string> = {
  received: "受付待ち",
  awaiting_arrival: "到着待ち",
  diagnosing: "診断中",
  awaiting_reply: "見積の返事・入金待ち",
  waiting_parts: "部品待ち",
  repairing: "修理中",
  inspecting: "検品中",
  returned: "返送済み",
  cancelled: "取消",
};

export const rmaStatusLabel: Record<string, string> = {
  preparing: "RMA準備中",
  sent: "代理店へ発送済み",
  replaced: "交換品を受領",
  refunded: "返金",
  rejected: "却下",
};

/** 仕入れのモノの状態（仕様書 F3） */
export const purchaseStatusLabel: Record<string, string> = {
  ordered: "到着待ち",
  in_transit: "輸送中",
  arrived: "到着済み",
  partially_received: "一部在庫反映",
  received: "在庫反映済み",
  cancelled: "取消",
};

/** 届かなかった分を閉じた理由 */
export const closeReasonLabel: Record<string, string> = {
  shortage: "欠品",
  cancelled: "キャンセル",
};

/** 仕入れの支払いがどうやって分かったか */
export const paidSourceLabel: Record<string, string> = {
  at_order: "注文と同時に支払い",
  manual: "手で記録",
  statement: "明細と照合",
};

export const carrierLabel: Record<string, string> = {
  yamato: "ヤマト運輸",
  sagawa: "佐川急便",
  japanpost: "日本郵便",
  seino: "西濃運輸",
  amazon: "Amazon配送",
  other: "その他",
};

export const paymentMethodLabel: Record<string, string> = {
  card: "カード",
  bank: "振込",
  cash: "現金",
  cod: "代引き",
  other: "その他",
  prepaid: "前払いから",
};

export const partCategoryLabel: Record<string, string> = {
  cpu: "CPU",
  gpu: "GPU",
  motherboard: "マザーボード",
  memory: "メモリ",
  ssd: "SSD",
  psu: "電源",
  cooler: "CPUクーラー",
  case: "ケース",
  fan: "ファン",
  os: "OS",
  other: "その他",
};

export const documentKindLabel: Record<string, string> = {
  receipt: "領収書",
  invoice: "請求書",
  delivery_note: "納品書",
  warranty_card: "保証書",
  quote: "見積書",
  setup_guide: "説明書",
  photo: "写真",
  rma_form: "RMA申請書",
  filing: "届出・申告",
  contract: "契約書",
  other: "その他",
};

export const documentSourceLabel: Record<string, string> = {
  email: "メール",
  upload: "アップロード",
  generated: "システムが作成",
  scan: "スキャン",
  folder: "取り込みフォルダ",
};

export function label(map: Record<string, string>, code: string | null | undefined): string {
  if (code == null) return "—";
  return map[code] ?? code;
}
