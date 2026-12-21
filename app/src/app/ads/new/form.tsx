"use client";

import { startTransition, useActionState, useState } from "react";
import { planAction, recommendAction, saveDraftAction, sbAssetsAction } from "../actions";
import { LOOKBACKS, MATCH_LABEL, SB_LIMITS, SD_TARGET_LABEL, SP_TARGETING_NAME, assetValue, type MatchType, type SdTargetKind, type SpTargeting } from "@/lib/amazon-ads/create-calc";
import { splitBudgetBy } from "@/lib/amazon-ads/plan-calc";

const PLAN_KINDS: { kind: SpTargeting; label: string; weight: number }[] = [
  { kind: "auto", label: "オート", weight: 30 },
  { kind: "manual", label: "マニュアル（キーワード）", weight: 50 },
  { kind: "product", label: "商品ターゲティング", weight: 20 },
];
import { ExtraGroupsFields } from "./extra-groups";
import { ProductTargetsSection } from "./product-targets";

type Listing = { id: number; skuCode: string; skuName: string; sellerSku: string; asin: string; fulfillment: string };

type Kind = "auto" | "manual" | "product" | "T00020" | "T00030" | "sb_video" | "sb_brand_video" | "sb_collection_manual" | "sb_collection_auto" | "sb_spotlight";
const SB_NAME: Partial<Record<Kind, string>> = {
  sb_video: "SB動画",
  sb_brand_video: "SBブランド動画",
  sb_collection_manual: "SBコレクション",
  sb_collection_auto: "SBコレクション自動",
  sb_spotlight: "SBスポットライト",
};

const input = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm";

/** 新しい広告（SP・SD・SB）の下書き。保存しても、承認するまで何も作らない */
export function NewCampaignForm({
  listings,
  month,
  capRoom,
  initial,
  sale,
}: {
  listings: Listing[];
  month: string;
  capRoom: number | null;
  /** 「マニュアルを作る」案から来たとき：マニュアル・出品・キーワードを入れておく */
  initial?: { listingIds: string[]; keywords: string } | null;
  /** 機種を選ぶセールから来たとき：終わる日時を目立たせる */
  sale?: boolean;
}) {
  const [state, action, pending] = useActionState(saveDraftAction, null);
  const [kind, setKind] = useState<Kind>(initial ? "manual" : "auto");
  const targeting = kind === "auto" ? "auto" : kind === "product" ? "product" : "manual";
  const [targets, setTargets] = useState("");
  const isSd = kind === "T00020" || kind === "T00030";
  const isSb = kind.startsWith("sb_");
  const isSbVideo = kind === "sb_video" || kind === "sb_brand_video";
  const isCollection = kind === "sb_collection_manual" || kind === "sb_collection_auto";
  const listingAsins = [...new Set(listings.map((l) => l.asin))];
  const [landingType, setLandingType] = useState<"ASIN_LIST" | "STORE">("ASIN_LIST");
  const usesKeywords = kind === "manual" || isSb;
  const [sb, sbAction, sbPending] = useActionState(sbAssetsAction, null);
  const [listingId, setListingId] = useState<string>(initial?.listingIds[0] ?? (listings[0] ? String(listings[0].id) : ""));
  const [picks, setPicks] = useState<string[]>(initial?.listingIds.length ? initial.listingIds : listings[0] ? [String(listings[0].id)] : []);
  const chosen = isSb ? [listingId] : picks;
  const firstSku = listings.find((l) => String(l.id) === chosen[0])?.skuCode ?? "";
  const sku = chosen.length > 1 ? `${firstSku} 他${chosen.length - 1}` : firstSku;
  const [name, setName] = useState<string | null>(null);
  const autoName = isSb
    ? `${sku} ${SB_NAME[kind]} ${month}`
    : isSd
      ? `${sku} SD ${kind === "T00020" ? "商品" : "オーディエンス"} ${month}`
      : `${sku} SP${SP_TARGETING_NAME[targeting]} ${month}`;
  const [keywords, setKeywords] = useState(initial?.keywords ?? "");
  const [rec, recAction, recPending] = useActionState(recommendAction, null);
  const [plan, planRun, planPending] = useActionState(planAction, null);
  const [planTotal, setPlanTotal] = useState<string>(String(capRoom !== null ? Math.max(200, Math.min(1500, Math.floor(capRoom / 100) * 100)) : 1500));
  const [planKinds, setPlanKinds] = useState<Record<SpTargeting, { on: boolean; weight: string }>>({
    auto: { on: true, weight: "30" },
    manual: { on: true, weight: "50" },
    product: { on: true, weight: "20" },
  });
  const planWeights = Object.fromEntries(PLAN_KINDS.filter((p) => planKinds[p.kind].on).map((p) => [p.kind, Number(planKinds[p.kind].weight)]));
  const planSplit = splitBudgetBy(Number(planTotal), planWeights);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [recMatch, setRecMatch] = useState<MatchType>("EXACT");
  const addPicked = () => {
    if (!rec?.ok) return;
    const lines = rec.keywords
      .filter((k) => picked.has(k.keyword))
      .map((k) => [k.keyword, MATCH_LABEL[recMatch], k.bids[recMatch] ?? ""].filter((x) => x !== "").join(", "));
    setKeywords((cur) => [cur.trim(), ...lines].filter(Boolean).join("\n"));
    setPicked(new Set());
  };
  return (
    <form
      // action={…} で送ると、送ったあとに React が入力を初期値に戻す（種類が SP オートに戻り、ちがう種類で保存される）。
      // 戻さないように、自分で中身を集めて送る
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
      className="flex max-w-2xl flex-col gap-5"
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold">種類</legend>
        <div className="flex flex-col gap-2 text-sm">
          {(
            [
              ["auto", "SP オート（Amazon が検索語句・商品を選ぶ）"],
              ["manual", "SP マニュアル（キーワードを自分で決める）"],
              ["product", "SP 商品ターゲティング（狙う商品・カテゴリを自分で決める。商品ページなどに出す）"],
              ["T00020", "SD 商品ターゲティング（似ている商品・指定した商品のページに出す）"],
              ["T00030", "SD オーディエンス（商品を見た人・買った人に出す）"],
              ["sb_video", "SB 動画（検索結果に動画を出す。見た人は商品ページへ）"],
              ["sb_brand_video", "SB ブランド動画（ロゴ・見出しつきの動画。見た人はストアへ）"],
              ["sb_collection_manual", "SB コレクション（自社の商品を3〜10件選んで並べる。見出しは Amazon が作る）"],
              ["sb_collection_auto", "SB コレクション・自動（並べる商品を Amazon が選ぶ）"],
              ["sb_spotlight", "SB ストアスポットライト（ストアのページを3つ並べる。見た人はストアへ）"],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2">
              <input type="radio" name="kind" value={v} checked={kind === v} onChange={() => setKind(v)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {isSb ? (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">広告する機種（出品）</span>
          <select name="listingId" value={listingId} onChange={(e) => setListingId(e.target.value)} className={input}>
            {listings.map((l) => (
              <option key={l.id} value={l.id}>
                {l.skuCode}（{l.fulfillment.toUpperCase()}・{l.sellerSku}・{l.asin}）{l.skuName}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="mb-1 font-bold">広告する機種（出品）・複数選べます</legend>
          <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-[#cfcfc8] bg-white px-3 py-2">
            {listings.map((l) => (
              <li key={l.id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name="listingId"
                    value={l.id}
                    checked={picks.includes(String(l.id))}
                    onChange={(e) => setPicks((cur) => (e.target.checked ? [...cur, String(l.id)] : cur.filter((x) => x !== String(l.id))))}
                  />
                  <span className="font-mono text-xs">{l.skuCode}</span>
                  <span className="text-xs text-stone-600">
                    {l.fulfillment.toUpperCase()}・{l.sellerSku}・{l.asin}
                  </span>
                  <span className="truncate">{l.skuName}</span>
                </label>
              </li>
            ))}
          </ul>
          <span className="text-xs text-stone-600">
            親 ASIN には広告を出せないので、バリエーション（子）の出品を選びます。選んだ出品はすべて同じキャンペーン・広告グループに入ります。
          </span>
        </fieldset>
      )}

      {(kind === "auto" || kind === "manual" || kind === "product") && (
        <section className="flex flex-col gap-3 rounded-lg border border-[#c9d6f5] bg-[#f3f6fd] px-4 py-3 text-sm">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-xs font-bold">まとめて作る種類と、予算の割合</legend>
            {PLAN_KINDS.map((p) => (
              <div key={p.kind} className="flex flex-wrap items-center gap-2">
                <label className="flex w-52 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={planKinds[p.kind].on}
                    onChange={(e) => setPlanKinds((cur) => ({ ...cur, [p.kind]: { ...cur[p.kind], on: e.target.checked } }))}
                  />
                  {p.label}
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  aria-label={`${p.label}の割合`}
                  disabled={!planKinds[p.kind].on}
                  value={planKinds[p.kind].weight}
                  onChange={(e) => setPlanKinds((cur) => ({ ...cur, [p.kind]: { ...cur[p.kind], weight: e.target.value } }))}
                  className={`${input} w-20 text-right font-mono disabled:opacity-50`}
                />
                <span className="w-24 text-right font-mono text-xs text-stone-700">
                  {planKinds[p.kind].on && planSplit?.[p.kind] !== undefined ? `${planSplit[p.kind]!.toLocaleString("ja-JP")}円` : "—"}
                </span>
              </div>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold">合わせた1日の予算（円）</span>
              <input type="number" min={100} step={100} value={planTotal} onChange={(e) => setPlanTotal(e.target.value)} className={`${input} w-36 text-right font-mono`} />
            </label>
            <button
              type="button"
              disabled={planPending || chosen.length === 0 || !planSplit}
              onClick={() => {
                const fd = new FormData();
                for (const id of chosen) fd.append("listingId", id);
                fd.set("totalBudget", planTotal);
                for (const p of PLAN_KINDS) {
                  if (!planKinds[p.kind].on) continue;
                  fd.append("planKind", p.kind);
                  fd.set(`planWeight_${p.kind}`, planKinds[p.kind].weight);
                }
                startTransition(() => planRun(fd));
              }}
              className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60"
            >
              {planPending ? "Claude が考えています…（30秒〜1分ほど）" : "Claude に設定を考えてもらう（選んだ種類をまとめて）"}
            </button>
          </div>
          <p className="text-xs leading-5 text-stone-700">
            選んだ出品で、チェックした種類の SP の下書きをまとめて作ります。Claude が決めるのは名前・キーワードと一致の種類、商品ターゲティングで狙うカテゴリ・競合の商品・自社の機種、考えの説明です。
            競合の商品は、Amazon のカタログ（SP-API）で見つかった実在の商品の中から選びます。入札は Amazon のおすすめ入札と目標の ACOS からプログラムで計算し、予算は上の額を割合で分けます（100円単位。端数は割合のいちばん大きい種類へ）。
            下の欄は使いません。作った下書きは「広告の運用」で確かめて承認します。
            {capRoom !== null && ` 広告の1日の上限の残り：${capRoom.toLocaleString("ja-JP")}円（承認待ちの下書きを含めて）。`}
          </p>
          {plan && !plan.ok && (
            <p role="alert" className="text-[#8a1c12]">
              {plan.message}
            </p>
          )}
        </section>
      )}

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">キャンペーン名</span>
        <input name="name" value={name ?? autoName} onChange={(e) => setName(e.target.value)} maxLength={128} className={input} />
      </label>

      <div className="flex flex-wrap gap-5">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">1日の予算（円）</span>
          <input name="dailyBudget" type="number" min={100} step={100} defaultValue={1000} className={`${input} w-36 text-right font-mono`} />
        </label>
        {(kind === "auto" || kind === "manual" || kind === "product") && (
          <label className={`flex flex-col gap-1.5 text-sm ${sale ? "rounded-md bg-[#fdebd9] px-2 py-1" : ""}`}>
            <span className="font-bold">終わる日時（セール専用のときだけ）</span>
            <input name="endsAt" type="datetime-local" className={`${input} w-56 font-mono`} />
            <span className="text-xs text-stone-600">日本時間。この日時に Amazon が配信を止めます。空なら終わりなし。</span>
          </label>
        )}
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">入札（円）</span>
          <input name="defaultBid" type="number" min={2} step={1} defaultValue={50} className={`${input} w-28 text-right font-mono`} />
          <span className="text-xs text-stone-600">
            {isSd
              ? "ターゲットに使う額（クリック課金）"
              : targeting === "auto"
                ? "オートのターゲットに使う額"
                : targeting === "product"
                  ? "狙う先で入札を書かなかったときの額"
                  : "キーワードで入札を書かなかったときの額"}
          </span>
        </label>
      </div>

      {kind === "product" && <ProductTargetsSection chosen={chosen} value={targets} onChange={setTargets} />}

      {kind === "T00020" && (
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-bold">出す場所</legend>
          {(["similar_product", "asin"] as SdTargetKind[]).map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input type="checkbox" name="sdKind" value={k} defaultChecked={k === "similar_product"} />
              {SD_TARGET_LABEL[k]}
            </label>
          ))}
          <textarea name="asins" rows={3} className={`${input} font-mono`} placeholder="指定した商品のページに出すときの ASIN（空白・改行・コンマで区切る。B0… 99件まで）" />
        </fieldset>
      )}

      {kind === "T00030" && (
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-bold">出す相手</legend>
          {(["views_exact", "views_similar", "purchases_exact"] as SdTargetKind[]).map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input type="checkbox" name="sdKind" value={k} defaultChecked={k === "views_exact"} />
              {SD_TARGET_LABEL[k]}
            </label>
          ))}
          <label className="flex items-center gap-2">
            さかのぼる日数
            <select name="lookback" defaultValue="30" className={input}>
              {LOOKBACKS.map((d) => (
                <option key={d} value={d}>
                  {d}日
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      )}

      {isSb && (
        <section className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => startTransition(() => sbAction())} disabled={sbPending} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60">
              {sbPending ? "読んでいます…" : sb?.ok ? "素材とブランドを読み直す" : "素材とブランドを読み込む"}
            </button>
            <span className="text-xs leading-5 text-stone-600">
              動画・ロゴは、広告の管理画面の「クリエイティブアセット」に先に登録しておきます。ここでは選ぶだけです（読むだけ）。
            </span>
          </div>
          {sb && !sb.ok && <p className="text-[#8a1c12]">{sb.message}</p>}
          {sb?.ok && (
            <>
              <label className="flex flex-col gap-1.5">
                <span className="font-bold">ブランド</span>
                <select name="brand" className={input} defaultValue={`${sb.brands[0].entityId}|${sb.brands[0].name}`}>
                  {sb.brands.map((b) => (
                    <option key={b.entityId} value={`${b.entityId}|${b.name}`}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>

              {isSbVideo && (
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1 font-bold">動画</legend>
                  {sb.videos.length === 0 ? (
                    <p className="text-[#7a2e05]">使える動画がありません。クリエイティブアセットに動画を登録し、審査が済んでから読み直してください。</p>
                  ) : (
                    <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                      {sb.videos.map((v, i) => (
                        <li key={assetValue(v)}>
                          <label className="flex flex-wrap items-center gap-2">
                            <input type="radio" name="video" value={assetValue(v)} defaultChecked={i === 0} />
                            <span>{v.name}</span>
                            <span className="font-mono text-xs text-stone-500">
                              {[v.durationSec !== null ? `${v.durationSec}秒` : null, v.width && v.height ? `${v.width}×${v.height}` : null].filter(Boolean).join("・")}
                            </span>
                            {v.url && (
                              <a href={v.url} target="_blank" rel="noreferrer" className="text-xs">
                                見る
                              </a>
                            )}
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </fieldset>
              )}

              {kind !== "sb_video" && (
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1 font-bold">ロゴ{isCollection ? "（なくてもよい）" : ""}</legend>
                  {sb.logos.length === 0 && !isCollection ? (
                    <p className="text-[#7a2e05]">使えるロゴがありません。クリエイティブアセットにロゴを登録してから読み直してください。</p>
                  ) : (
                    <ul className="flex flex-wrap gap-3">
                      {isCollection && (
                        <li>
                          <label className="flex min-h-[3.25rem] items-center gap-2 rounded-md border border-stone-200 px-2 py-1.5">
                            <input type="radio" name="logo" value="" defaultChecked={sb.logos.length === 0} />
                            付けない
                          </label>
                        </li>
                      )}
                      {sb.logos.map((l, i) => (
                        <li key={assetValue(l)}>
                          <label className="flex min-h-[3.25rem] items-center gap-2 rounded-md border border-stone-200 px-2 py-1.5">
                            <input type="radio" name="logo" value={assetValue(l)} defaultChecked={i === 0} />
                            {l.url ? (
                              // eslint-disable-next-line @next/next/no-img-element -- Amazon の素材置き場の画像（期限付きの URL）をそのまま見せる
                              <img src={l.url} alt={l.name} className="h-10 w-auto max-w-32 object-contain" />
                            ) : (
                              <span>{l.name}</span>
                            )}
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </fieldset>
              )}

              {(kind === "sb_brand_video" || kind === "sb_spotlight") && (
                <label className="flex flex-col gap-1.5">
                  <span className="font-bold">見出し（{SB_LIMITS.headlineMax}文字まで）</span>
                  <input name="headline" maxLength={SB_LIMITS.headlineMax} className={input} placeholder="例：組み立てたばかりのゲーミングPCを、すぐに" />
                </label>
              )}

              {kind === "sb_collection_manual" && (
                <>
                  <label className="flex flex-col gap-1.5">
                    <span className="font-bold">並べる商品の ASIN（3〜10件）</span>
                    <textarea name="asins" rows={4} defaultValue={listingAsins.slice(0, SB_LIMITS.collectionMax).join("\n")} className={`${input} font-mono`} />
                    <span className="text-xs text-stone-600">自社ブランドの商品だけです。空白・改行・コンマで区切ります。初めは、登録してある出品の ASIN を入れてあります。</span>
                  </label>
                  <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1 font-bold">見た人の行き先</legend>
                    <label className="flex items-center gap-2">
                      <input type="radio" name="landingType" value="ASIN_LIST" checked={landingType === "ASIN_LIST"} onChange={() => setLandingType("ASIN_LIST")} />
                      並べた商品のページ（Amazon が作る）
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" name="landingType" value="STORE" checked={landingType === "STORE"} onChange={() => setLandingType("STORE")} />
                      ストア
                    </label>
                  </fieldset>
                </>
              )}

              {(kind === "sb_brand_video" || kind === "sb_spotlight" || (kind === "sb_collection_manual" && landingType === "STORE")) && (
                <label className="flex flex-col gap-1.5">
                  <span className="font-bold">{kind === "sb_spotlight" ? "ストアのトップページの URL" : "ストアの URL"}</span>
                  <input name="landingUrl" type="url" className={`${input} font-mono`} placeholder="https://www.amazon.co.jp/stores/…" />
                </label>
              )}

              {kind === "sb_spotlight" && (
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 font-bold">並べるストアのページ（3つ）</legend>
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="grid gap-2 rounded-md border border-stone-200 px-3 py-2 sm:grid-cols-[8rem_1fr]">
                      <span className="text-xs font-bold text-stone-600 sm:col-span-2">カード{i + 1}</span>
                      <input name="cardAsin" aria-label={`カード${i + 1}の ASIN`} defaultValue={listingAsins[i] ?? ""} placeholder="B0…" className={`${input} font-mono`} />
                      <input name="cardHeadline" aria-label={`カード${i + 1}の見出し`} maxLength={SB_LIMITS.headlineMax} placeholder="見出し（例：RTX 5070 モデル）" className={input} />
                      <input name="cardUrl" aria-label={`カード${i + 1}のページの URL`} type="url" placeholder="https://www.amazon.co.jp/stores/…（ストアの中のページ）" className={`${input} font-mono sm:col-span-2`} />
                    </div>
                  ))}
                  <span className="text-xs text-stone-600">ASIN は、そのページで見せる代表の商品です。3つともちがうページにします。</span>
                </fieldset>
              )}
            </>
          )}
        </section>
      )}

      {usesKeywords && (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">キーワード（1行に1つ）</span>
          <textarea
            name="keywords"
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            rows={8}
            className={`${input} font-mono`}
            placeholder={"ゲーミングpc, 完全一致, 60\nrtx5070 pc, フレーズ一致\nゲーミングパソコン, 部分一致"}
          />
          <span className="text-xs leading-5 text-stone-600">
            「キーワード, 一致の種類, 入札」の順にコンマで区切ります。一致の種類（完全一致・フレーズ一致・部分一致）を省くと完全一致、入札を省くと上の入札額です。200件まで。
          </span>
        </label>
      )}

      {kind === "manual" && <ExtraGroupsFields listings={listings} chosen={chosen} />}

      {usesKeywords && (
        <section className="flex flex-col gap-2 rounded-lg border border-stone-300 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                // フォームごと送ると、送ったあとに入力が初期値に戻るので、機種だけを渡す
                const fd = new FormData();
                for (const id of chosen) fd.append("listingId", id);
                startTransition(() => recAction(fd));
              }}
              disabled={recPending} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60">
              {recPending ? "読んでいます…" : "Amazon のおすすめキーワードを見る"}
            </button>
            <span className="text-xs text-stone-600">選んだ出品の ASIN から、クリックの多い順に出します（読むだけ）。</span>
          </div>
          {rec && !rec.ok && <p className="text-sm text-[#8a1c12]">{rec.message}</p>}
          {rec?.ok && (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-2">
                  入れるときの一致の種類
                  <select value={recMatch} onChange={(e) => setRecMatch(e.target.value as MatchType)} className={input}>
                    {(["EXACT", "PHRASE", "BROAD"] as const).map((m) => (
                      <option key={m} value={m}>
                        {MATCH_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" onClick={addPicked} disabled={picked.size === 0} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-50">
                  選んだ {picked.size}件をキーワードに入れる
                </button>
              </div>
              <ul className="grid max-h-80 gap-1 overflow-y-auto text-sm sm:grid-cols-2">
                {rec.keywords.map((k) => (
                  <li key={k.keyword}>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={picked.has(k.keyword)}
                        onChange={(e) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (e.target.checked) next.add(k.keyword);
                            else next.delete(k.keyword);
                            return next;
                          })
                        }
                      />
                      <span>{k.keyword}</span>
                      {k.bids[recMatch] !== undefined && <span className="font-mono text-xs text-stone-500">おすすめ入札 {k.bids[recMatch]}円</span>}
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <div className="flex flex-col gap-1.5">
        <button type="submit" disabled={pending || listings.length === 0 || chosen.length === 0} className="inline-flex min-h-10 items-center self-start rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "保存しています…" : "下書きを保存（まだ作りません）"}
        </button>
        {state && !state.ok && (
          <p role="alert" className="text-sm text-[#8a1c12]">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
