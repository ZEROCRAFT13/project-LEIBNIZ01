"use client";

import { startTransition, useActionState, useState } from "react";
import { recommendAction, saveDraftAction, sbAssetsAction } from "../actions";
import { LOOKBACKS, MATCH_LABEL, SB_LIMITS, SD_TARGET_LABEL, assetValue, type MatchType, type SdTargetKind } from "@/lib/amazon-ads/create-calc";

type Listing = { id: number; skuCode: string; skuName: string; sellerSku: string; asin: string; fulfillment: string };

const input = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm";

/** 新しい広告（SP・SD・SB）の下書き。保存しても、承認するまで何も作らない */
export function NewCampaignForm({ listings, month }: { listings: Listing[]; month: string }) {
  const [state, action, pending] = useActionState(saveDraftAction, null);
  const [kind, setKind] = useState<"auto" | "manual" | "T00020" | "T00030" | "sb_video" | "sb_brand_video">("auto");
  const targeting = kind === "auto" ? "auto" : "manual";
  const isSd = kind === "T00020" || kind === "T00030";
  const isSb = kind === "sb_video" || kind === "sb_brand_video";
  const usesKeywords = kind === "manual" || isSb;
  const [sb, sbAction, sbPending] = useActionState(sbAssetsAction, null);
  const [listingId, setListingId] = useState<string>(listings[0] ? String(listings[0].id) : "");
  const sku = listings.find((l) => String(l.id) === listingId)?.skuCode ?? "";
  const [name, setName] = useState<string | null>(null);
  const autoName = isSb
    ? `${sku} SB${kind === "sb_video" ? "動画" : "ブランド動画"} ${month}`
    : isSd
      ? `${sku} SD ${kind === "T00020" ? "商品" : "オーディエンス"} ${month}`
      : `${sku} SP${targeting === "auto" ? "オート" : "マニュアル"} ${month}`;
  const [keywords, setKeywords] = useState("");
  const [rec, recAction, recPending] = useActionState(recommendAction, null);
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
    <form action={action} className="flex max-w-2xl flex-col gap-5">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-bold">種類</legend>
        <div className="flex flex-col gap-2 text-sm">
          {(
            [
              ["auto", "SP オート（Amazon が検索語句・商品を選ぶ）"],
              ["manual", "SP マニュアル（キーワードを自分で決める）"],
              ["T00020", "SD 商品ターゲティング（似ている商品・指定した商品のページに出す）"],
              ["T00030", "SD オーディエンス（商品を見た人・買った人に出す）"],
              ["sb_video", "SB 動画（検索結果に動画を出す。見た人は商品ページへ）"],
              ["sb_brand_video", "SB ブランド動画（ロゴ・見出しつきの動画。見た人はストアへ）"],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2">
              <input type="radio" name="kind" value={v} checked={kind === v} onChange={() => setKind(v)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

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

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">キャンペーン名</span>
        <input name="name" value={name ?? autoName} onChange={(e) => setName(e.target.value)} maxLength={128} className={input} />
      </label>

      <div className="flex flex-wrap gap-5">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">1日の予算（円）</span>
          <input name="dailyBudget" type="number" min={100} step={100} defaultValue={1000} className={`${input} w-36 text-right font-mono`} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">入札（円）</span>
          <input name="defaultBid" type="number" min={2} step={1} defaultValue={50} className={`${input} w-28 text-right font-mono`} />
          <span className="text-xs text-stone-600">
            {isSd ? "ターゲットに使う額（クリック課金）" : targeting === "auto" ? "オートのターゲットに使う額" : "キーワードで入札を書かなかったときの額"}
          </span>
        </label>
      </div>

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
              {kind === "sb_brand_video" && (
                <>
                  <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1 font-bold">ロゴ</legend>
                    {sb.logos.length === 0 ? (
                      <p className="text-[#7a2e05]">使えるロゴがありません。クリエイティブアセットにロゴを登録してから読み直してください。</p>
                    ) : (
                      <ul className="flex flex-wrap gap-3">
                        {sb.logos.map((l, i) => (
                          <li key={assetValue(l)}>
                            <label className="flex items-center gap-2 rounded-md border border-stone-200 px-2 py-1.5">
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
                  <label className="flex flex-col gap-1.5">
                    <span className="font-bold">見出し（{SB_LIMITS.headlineMax}文字まで）</span>
                    <input name="headline" maxLength={SB_LIMITS.headlineMax} className={input} placeholder="例：組み立てたばかりのゲーミングPCを、すぐに" />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="font-bold">ストアの URL</span>
                    <input name="landingUrl" type="url" className={`${input} font-mono`} placeholder="https://www.amazon.co.jp/stores/…" />
                  </label>
                </>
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

      {usesKeywords && (
        <section className="flex flex-col gap-2 rounded-lg border border-stone-300 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                // フォームごと送ると、送ったあとに入力が初期値に戻るので、機種だけを渡す
                const fd = new FormData();
                fd.set("listingId", listingId);
                startTransition(() => recAction(fd));
              }}
              disabled={recPending} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60">
              {recPending ? "読んでいます…" : "Amazon のおすすめキーワードを見る"}
            </button>
            <span className="text-xs text-stone-600">選んだ機種の ASIN から、クリックの多い順に出します（読むだけ）。</span>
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
        <button type="submit" disabled={pending || listings.length === 0} className="inline-flex min-h-10 items-center self-start rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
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
