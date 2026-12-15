// 受信箱：問い合わせのメールの見分け方（作ったダミーのアドレス・文だけ）
import { describe, expect, it } from "vitest";
import {
  classifyInboxMail,
  decodeMimeWords,
  findMailRefs,
  inboxAddressesFromEnv,
  inboxMailQuery,
  parseAddressList,
  replyDueAt,
} from "@/lib/pii/inbox-calc";

const INBOX = ["info@zerobit.example", "support@zerobit.example"];
const h = (from: string, to = "support@zerobit.example") => ({ from, to, cc: "", deliveredTo: "", subject: "" });

describe("問い合わせ用のアドレス", () => {
  it("コンマか空白で区切る。会社のドメインでない・形がちがうものがあれば読まない", () => {
    expect(inboxAddressesFromEnv({ GMAIL_INBOX_TO: " Info@zerobit.example, support@zerobit.example " }, "zerobit.example")).toEqual(INBOX);
    expect(inboxAddressesFromEnv({ GMAIL_INBOX_TO: "info@zerobit.example support@zerobit.example" }, "zerobit.example")).toEqual(INBOX);
    expect(inboxAddressesFromEnv({ GMAIL_INBOX_TO: "info@zerobit.example,me@gmail.com" }, "zerobit.example")).toBeNull();
    expect(inboxAddressesFromEnv({ GMAIL_INBOX_TO: "info zerobit" }, "zerobit.example")).toBeNull();
    expect(inboxAddressesFromEnv({}, "zerobit.example")).toBeNull();
  });

  it("Gmail に頼む条件は、どれかのあて先に届いたもの", () => {
    expect(inboxMailQuery(3, INBOX)).toBe(
      "newer_than:3d -in:sent -in:drafts -in:spam -in:trash {to:info@zerobit.example to:support@zerobit.example}",
    );
  });
});

describe("あて先・差出人を読む", () => {
  it("名前とアドレスに分ける。引用符の中のコンマで切らない", () => {
    expect(parseAddressList('"テスト, 太郎" <Taro@Example.jp>, hanako@example.jp')).toEqual([
      { name: "テスト, 太郎", address: "taro@example.jp" },
      { name: "", address: "hanako@example.jp" },
    ]);
    expect(parseAddressList("")).toEqual([]);
  });

  it("エンコードされた名前（B・Q、ISO-2022-JP）を文字にする", () => {
    const b = Buffer.from("テスト 太郎", "utf8").toString("base64");
    expect(parseAddressList(`=?UTF-8?B?${b}?= <taro@example.jp>`)[0].name).toBe("テスト 太郎");
    expect(decodeMimeWords("=?utf-8?Q?caf=C3=A9_au_lait?=")).toBe("café au lait");
    expect(decodeMimeWords("=?ISO-2022-JP?B?GyRCJUYlOSVIGyhC?=")).toBe("テスト");
    expect(decodeMimeWords(`=?UTF-8?B?${Buffer.from("テス").toString("base64")}?= =?UTF-8?B?${Buffer.from("ト").toString("base64")}?=`)).toBe("テスト");
  });
});

describe("取り込むメールを見分ける", () => {
  it("Amazon の購入者のメッセージ（中継アドレス）は Amazon の会話。届いたあて先も分かる", () => {
    expect(classifyInboxMail(h("購入者 <abcd1234efgh@marketplace.amazon.co.jp>"), INBOX, "zerobit.example")).toMatchObject({
      kind: "import",
      channel: "amazon",
      mailbox: "support@zerobit.example",
    });
  });

  it("ふつうのお客様のメールは Gmail の会話。あて先が分からなくても落とさない", () => {
    expect(classifyInboxMail(h("taro@example.jp", "info@zerobit.example"), INBOX, "zerobit.example")).toMatchObject({
      kind: "import",
      channel: "gmail",
      mailbox: "info@zerobit.example",
    });
    expect(classifyInboxMail(h("taro@example.jp", "undisclosed-recipients:;"), INBOX, "zerobit.example")).toMatchObject({
      kind: "import",
      mailbox: null,
    });
  });

  it("社内・Amazon からのお知らせ・仕入れ先のショップ・自動送信は取り込まない", () => {
    const skip = (from: string) => classifyInboxMail(h(from), INBOX, "zerobit.example");
    expect(skip("owner@zerobit.example")).toEqual({ kind: "skip", reason: "internal" });
    expect(skip("Amazon <seller-notification@amazon.co.jp>")).toEqual({ kind: "skip", reason: "amazon_notice" });
    expect(skip("auto-confirm@amazon.co.jp")).toEqual({ kind: "skip", reason: "amazon_notice" });
    expect(skip("order@mail.dospara.co.jp")).toEqual({ kind: "skip", reason: "shop" });
    expect(skip("noreply@example.com")).toEqual({ kind: "skip", reason: "auto_sender" });
    expect(skip("MAILER-DAEMON@example.com")).toEqual({ kind: "skip", reason: "auto_sender" });
    expect(skip("")).toEqual({ kind: "skip", reason: "auto_sender" });
  });
});

describe("返信の期限と番号", () => {
  it("Amazon は24時間。Gmail は決めない", () => {
    const at = new Date("2026-12-15T01:00:00Z");
    expect(replyDueAt("amazon", at)?.toISOString()).toBe("2026-12-16T01:00:00.000Z");
    expect(replyDueAt("gmail", at)).toBeNull();
  });

  it("管理番号と注文番号を拾う（全角・ハイフンのゆれ、重なりは1つに）", () => {
    expect(findMailRefs("ＺＢ－２６０９－０１１８ の件です。zb26090118 と 注文 503-1234567-7654321、再掲 503-1234567-7654321")).toEqual({
      mgmtNos: ["ZB-2609-0118"],
      orderNos: ["503-1234567-7654321"],
    });
    expect(findMailRefs("電話 090-1234-5678、郵便 123-4567")).toEqual({ mgmtNos: [], orderNos: [] });
  });
});
