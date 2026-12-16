import "server-only";
import type { PoolClient } from "pg";
import { withActor } from "@/lib/db";
import type { LedgerImport } from "@/lib/listing/ledger-import-calc";

// 台帳のバックアップを DB に入れる（1つのトランザクション。人の操作として監査ログに残る）。
//   ・同じ key のものは上書きする。バックアップにないものは消す（機種を作った子と、使われている部品・種類は残して「使わない」にする）
//   ・子の構成から機種を作るのは別の処理（ここでは sku_id に触らない）

export type ImportCounts = { categories: number; parts: number; series: number; children: number; removed: number; kept: number };

const J = (v: unknown) => JSON.stringify(v);

export async function importLedger(userId: number, fileName: string, data: LedgerImport): Promise<{ counts: ImportCounts; notes: string[] }> {
  const notes = [...data.notes];
  const counts: ImportCounts = { categories: data.categories.length, parts: data.parts.length, series: data.series.length, children: 0, removed: 0, kept: 0 };
  await withActor({ kind: "user", userId }, async (c) => {
    await saveSettings(c, data);

    // 部品の種類
    await c.query(
      `INSERT INTO core.listing_categories (key, name, part_category, max_qty, slots, sum_qty, in_list, sort_order)
       SELECT key, name, part_category, max_qty, slots, sum_qty, in_list, sort_order
         FROM jsonb_to_recordset($1::jsonb) AS x(key text, name text, part_category text, max_qty int, slots int, sum_qty boolean, in_list boolean, sort_order int)
       ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, part_category = EXCLUDED.part_category, max_qty = EXCLUDED.max_qty,
         slots = EXCLUDED.slots, sum_qty = EXCLUDED.sum_qty, in_list = EXCLUDED.in_list, sort_order = EXCLUDED.sort_order`,
      [J(data.categories.map((x) => ({ key: x.key, name: x.name, part_category: x.partCategory, max_qty: x.maxQty, slots: x.slots, sum_qty: x.sumQty, in_list: x.inList, sort_order: x.sortOrder })))],
    );

    // 出品用の部品
    await c.query(
      `INSERT INTO core.listing_parts (key, category_key, name, title_text, amazon_text, desc_text, code, code_auto, est_cost, attrs, image, active, sort_order)
       SELECT key, category_key, name, title_text, amazon_text, desc_text, code, code_auto, est_cost, attrs, image, true, sort_order
         FROM jsonb_to_recordset($1::jsonb) AS x(key text, category_key text, name text, title_text text, amazon_text text, desc_text text,
                                                 code text, code_auto boolean, est_cost bigint, attrs jsonb, image jsonb, sort_order int)
       ON CONFLICT (key) DO UPDATE SET category_key = EXCLUDED.category_key, name = EXCLUDED.name, title_text = EXCLUDED.title_text,
         amazon_text = EXCLUDED.amazon_text, desc_text = EXCLUDED.desc_text, code = EXCLUDED.code, code_auto = EXCLUDED.code_auto,
         est_cost = EXCLUDED.est_cost, attrs = EXCLUDED.attrs, image = EXCLUDED.image, active = true, sort_order = EXCLUDED.sort_order`,
      [
        J(
          data.parts.map((p) => ({
            key: p.key, category_key: p.categoryKey, name: p.name, title_text: p.titleText, amazon_text: p.amazonText, desc_text: p.descText,
            code: p.code, code_auto: p.codeAuto, est_cost: p.estCost, attrs: p.attrs, image: p.image, sort_order: p.sortOrder,
          })),
        ),
      ],
    );
    const partIds = new Map((await c.query<{ key: string; id: number }>(`SELECT key, id::int AS id FROM core.listing_parts`)).rows.map((r) => [r.key, r.id]));

    // シリーズ（1つずつ。項目・固定の部品・子の構成）
    const seriesKeys: string[] = [];
    for (const s of data.series) {
      seriesKeys.push(s.key);
      const {
        rows: [{ id: seriesId }],
      } = await c.query<{ id: number }>(
        `INSERT INTO core.listing_series (key, name, code, code_auto, parent_sku, parent_sku_auto, parent_live, product_type, variation_theme, warranty,
           default_qty, extra_cost, title_tpl, parent_title_tpl, sku_tpl, drop_parent_skus, vars, rules, descr, images, image_gen, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
         ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, code = EXCLUDED.code, code_auto = EXCLUDED.code_auto, parent_sku = EXCLUDED.parent_sku,
           parent_sku_auto = EXCLUDED.parent_sku_auto, parent_live = EXCLUDED.parent_live, product_type = EXCLUDED.product_type,
           variation_theme = EXCLUDED.variation_theme, warranty = EXCLUDED.warranty, default_qty = EXCLUDED.default_qty, extra_cost = EXCLUDED.extra_cost,
           title_tpl = EXCLUDED.title_tpl, parent_title_tpl = EXCLUDED.parent_title_tpl, sku_tpl = EXCLUDED.sku_tpl, drop_parent_skus = EXCLUDED.drop_parent_skus,
           vars = EXCLUDED.vars, rules = EXCLUDED.rules, descr = EXCLUDED.descr, images = EXCLUDED.images, image_gen = EXCLUDED.image_gen, sort_order = EXCLUDED.sort_order
         RETURNING id::int AS id`,
        [
          s.key, s.name, s.code, s.codeAuto, s.parentSku, s.parentSkuAuto, s.parentLive, s.productType, s.variationTheme, s.warranty,
          s.defaultQty, s.extraCost, s.titleTpl, s.parentTitleTpl, s.skuTpl, s.dropParentSkus, J(s.vars), J(s.rules), J(s.descr), J(s.images), J(s.imageGen), s.sortOrder,
        ],
      );
      // バリエーション項目：名前の入れ替えでぶつからないよう、いったん仮の名前にしてから入れる
      await c.query(`UPDATE core.listing_axes SET name = '~' || id WHERE series_id = $1`, [seriesId]);
      await c.query(
        `INSERT INTO core.listing_axes (series_id, key, name, category_key, column_field, col_tpl, unit_tpl, sort_order)
         SELECT $1, key, name, category_key, column_field, col_tpl, unit_tpl, sort_order
           FROM jsonb_to_recordset($2::jsonb) AS x(key text, name text, category_key text, column_field text, col_tpl text, unit_tpl text, sort_order int)
         ON CONFLICT (series_id, key) DO UPDATE SET name = EXCLUDED.name, category_key = EXCLUDED.category_key, column_field = EXCLUDED.column_field,
           col_tpl = EXCLUDED.col_tpl, unit_tpl = EXCLUDED.unit_tpl, sort_order = EXCLUDED.sort_order`,
        [
          seriesId,
          J(s.axes.map((a) => ({ key: a.key, name: a.name, category_key: a.categoryKey, column_field: a.columnField, col_tpl: a.colTpl, unit_tpl: a.unitTpl, sort_order: a.sortOrder }))),
        ],
      );
      await c.query(`DELETE FROM core.listing_axes WHERE series_id = $1 AND NOT (key = ANY($2::text[]))`, [seriesId, s.axes.map((a) => a.key)]);
      const axisIds = new Map((await c.query<{ key: string; id: number }>(`SELECT key, id::int AS id FROM core.listing_axes WHERE series_id = $1`, [seriesId])).rows.map((r) => [r.key, r.id]));

      await c.query(`DELETE FROM core.listing_series_fixed WHERE series_id = $1`, [seriesId]);
      if (s.fixed.length > 0) {
        await c.query(
          `INSERT INTO core.listing_series_fixed (series_id, slot_key, listing_part_id, qty)
           SELECT $1, slot_key, part_id, qty FROM jsonb_to_recordset($2::jsonb) AS x(slot_key text, part_id bigint, qty int)`,
          [seriesId, J(s.fixed.map((f) => ({ slot_key: f.slotKey, part_id: partIds.get(f.partKey), qty: f.qty })))],
        );
      }

      // 子の構成
      counts.children += s.children.length;
      await c.query(
        `INSERT INTO core.listing_children (series_id, key, sku, sku_auto, asin, live, enabled, price, amazon_price, adj, feat, ack_loss, ack_jump, last, overrides, sort_order)
         SELECT $1, key, sku, sku_auto, asin, live, enabled, price, amazon_price, adj, feat, ack_loss, ack_jump, last, overrides, sort_order
           FROM jsonb_to_recordset($2::jsonb) AS x(key text, sku text, sku_auto boolean, asin text, live boolean, enabled boolean, price bigint, amazon_price bigint,
                                                   adj bigint, feat text, ack_loss bigint, ack_jump bigint, last jsonb, overrides jsonb, sort_order int)
         ON CONFLICT (series_id, key) DO UPDATE SET sku = EXCLUDED.sku, sku_auto = EXCLUDED.sku_auto, asin = EXCLUDED.asin, live = EXCLUDED.live,
           enabled = EXCLUDED.enabled, price = EXCLUDED.price, amazon_price = EXCLUDED.amazon_price, adj = EXCLUDED.adj, feat = EXCLUDED.feat,
           ack_loss = EXCLUDED.ack_loss, ack_jump = EXCLUDED.ack_jump, last = EXCLUDED.last, overrides = EXCLUDED.overrides, sort_order = EXCLUDED.sort_order`,
        [
          seriesId,
          J(
            s.children.map((ch) => ({
              key: ch.key, sku: ch.sku, sku_auto: ch.skuAuto, asin: ch.asin, live: ch.live, enabled: ch.enabled, price: ch.price, amazon_price: ch.amazonPrice,
              adj: ch.adj, feat: ch.feat, ack_loss: ch.ackLoss, ack_jump: ch.ackJump, last: ch.last, overrides: ch.overrides, sort_order: ch.sortOrder,
            })),
          ),
        ],
      );
      // バックアップにない子：機種を作っていなければ消し、作っていれば「出品しない」にして残す
      const gone = await c.query<{ n: number }>(
        `WITH d AS (DELETE FROM core.listing_children WHERE series_id = $1 AND NOT (key = ANY($2::text[])) AND sku_id IS NULL RETURNING 1) SELECT count(*)::int AS n FROM d`,
        [seriesId, s.children.map((ch) => ch.key)],
      );
      counts.removed += gone.rows[0].n;
      const kept = await c.query(`UPDATE core.listing_children SET enabled = false WHERE series_id = $1 AND NOT (key = ANY($2::text[])) AND enabled`, [
        seriesId,
        s.children.map((ch) => ch.key),
      ]);
      counts.kept += kept.rowCount ?? 0;
      // バリエーション項目の値（入れ直す）
      const childIds = new Map((await c.query<{ key: string; id: number }>(`SELECT key, id::int AS id FROM core.listing_children WHERE series_id = $1`, [seriesId])).rows.map((r) => [r.key, r.id]));
      const sel = s.children.flatMap((ch) => ch.sel.map((x) => ({ child_id: childIds.get(ch.key), axis_id: axisIds.get(x.axisKey), part_id: partIds.get(x.partKey), qty: x.qty })));
      // 入れ直すのはバックアップにある子だけ（残した子の値はそのまま）
      await c.query(`DELETE FROM core.listing_child_parts WHERE child_id = ANY($1::bigint[])`, [s.children.map((ch) => childIds.get(ch.key))]);
      if (sel.length > 0) {
        await c.query(
          `INSERT INTO core.listing_child_parts (child_id, axis_id, listing_part_id, qty)
           SELECT child_id, axis_id, part_id, qty FROM jsonb_to_recordset($1::jsonb) AS x(child_id bigint, axis_id bigint, part_id bigint, qty int)`,
          [J(sel)],
        );
      }
    }

    // バックアップにないシリーズ：機種を作った子がなければ消す
    const goneSeries = await c.query<{ name: string }>(
      `DELETE FROM core.listing_series s WHERE NOT (key = ANY($1::text[]))
         AND NOT EXISTS (SELECT 1 FROM core.listing_children ch WHERE ch.series_id = s.id AND ch.sku_id IS NOT NULL) RETURNING name`,
      [seriesKeys],
    );
    if (goneSeries.rowCount) notes.push(`バックアップにないシリーズを ${goneSeries.rowCount} 件消しました（${goneSeries.rows.slice(0, 3).map((r) => r.name).join("、")}）。`);
    // バックアップにない部品：使われていなければ消し、使われていれば「使わない」にする
    const partKeys = data.parts.map((p) => p.key);
    await c.query(
      `DELETE FROM core.listing_parts p WHERE NOT (key = ANY($1::text[]))
         AND NOT EXISTS (SELECT 1 FROM core.listing_series_fixed f WHERE f.listing_part_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM core.listing_child_parts x WHERE x.listing_part_id = p.id)`,
      [partKeys],
    );
    await c.query(`UPDATE core.listing_parts SET active = false WHERE NOT (key = ANY($1::text[])) AND active`, [partKeys]);
    await c.query(
      `DELETE FROM core.listing_categories k WHERE NOT (key = ANY($1::text[]))
         AND NOT EXISTS (SELECT 1 FROM core.listing_parts p WHERE p.category_key = k.key)
         AND NOT EXISTS (SELECT 1 FROM core.listing_axes a WHERE a.category_key = k.key)`,
      [data.categories.map((x) => x.key)],
    );
    if (counts.kept > 0) notes.push(`機種を作ってある子の構成のうち、バックアップにない ${counts.kept} 件は消さずに「出品しない」にしました。`);

    await c.query(`INSERT INTO core.listing_imports (imported_by, file_name, ledger_version, counts, notes) VALUES ($1, $2, $3, $4, $5)`, [
      userId,
      fileName.slice(0, 200),
      data.version,
      J(counts),
      J(notes.slice(0, 50)),
    ]);
  });
  return { counts, notes };
}

async function saveSettings(c: PoolClient, data: LedgerImport) {
  const s = data.settings;
  await c.query(
    `UPDATE core.listing_settings SET tax_mode = $1, cost_in = $2, tax_rate = $3, fee_rate = $4, fee_tax = $5, target_margin = $6, min_margin = $7,
       round_unit = $8, round_ending = $9, jump_pct = $10, title_limit = $11, bullet_limit = $12, highlight_limit = $13, body_limit = $14,
       body_break = $15, brand = $16, image_base_url = $17, cost_lines = $18, strings = $19, column_rules = $20, image_shared = $21
     WHERE id = 1`,
    [
      s.taxMode, s.costIn, s.taxRate, s.feeRate, s.feeTax, s.targetMargin, s.minMargin, s.roundUnit, s.roundEnding, s.jumpPct,
      s.titleLimit, s.bulletLimit, s.highlightLimit, s.bodyLimit, s.bodyBreak, s.brand, s.imageBaseUrl,
      J(s.costLines), J(s.strings), J(s.columnRules), J(s.imageShared),
    ],
  );
}
