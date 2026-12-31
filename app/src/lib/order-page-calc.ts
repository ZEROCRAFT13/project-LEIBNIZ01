import type { Stage } from "@/lib/progress-calc";

// 進み具合のページに出す形と文（DB なし）

export type OrderView = {
  orderNo: string;
  orderedAt: string;
  shippedAt: string | null;
  closed: "cancelled" | "returned" | null;
  carrier: string | null;
  /** 発送予定日（発送する前だけ） */
  shipBy: string | null;
  /** 問題が発生したときのお知らせ（終わっていないもの） */
  notice: { body: string; at: string } | null;
  units: { name: string; stage: Stage; trackingNo: string | null; /** 届いた製品のシリアルを確かめ済み */ confirmed: boolean }[];
};

/** 注文のページのお問い合わせ。準備ができていなければ null */
export type OrderInquiry = { signedIn: boolean; /** 確認コードの送り先（伏せたもの） */ sendTo: string } | null;

/** メールアドレスを、本人には分かる形に伏せる（例 ta****@example.com） */
export const maskEmail = (email: string) => email.replace(/^(.{1,2})[^@]*@/, "$1****@");

/** 段階ごとの、お客様への説明 */
export const stageNote: Record<Stage, string> = {
  confirmed: "ご注文を確かめました。これから、組み立てに使うパーツを確保します。",
  allocated: "お客様のパソコンに使うパーツを確保しました。組み立ての順番をお待ちください。",
  assembling: "お客様のパソコンを組み立てています。",
  testing: "組み立てが終わり、配線や動作を検査しています。",
  finishing: "最終検査と、お届けのための梱包をしています。",
  shipped: "発送しました。",
};

/** 運送会社の公式の追跡ページ（番号は自分で入れてもらう） */
export const trackingPage: Record<string, string> = {
  yamato: "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko",
  sagawa: "https://www.sagawa-exp.co.jp/howto-search/",
  japanpost: "https://trackings.post.japanpost.jp/services/srv/search",
  seino: "https://www.seino.co.jp/seino/webservice/status/",
};

/** お客様用のページの URL。鍵は # のあとに置く（サーバーのアクセスの記録に残さない） */
export const orderPageUrl = (publicUrl: string, token: string) => `${publicUrl.trim().replace(/\/+$/, "")}/r/order#k=${token}`;
