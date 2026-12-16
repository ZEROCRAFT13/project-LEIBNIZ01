// 出品台帳の在庫ファイル（Amazon のテンプレートの Excel）の読み書きと、列のルールの自動作成。
// 台帳（ゲーミングPC出品台帳）の core.js からそのまま移したもの（Excel の中身を壊さないための細かい決まりが多いので、書き換えない）。
//   readTemplate … 見出しの行・列・選択肢・必須かどうか・Amazon 側の既定値を読む
//   writeTemplate … データの行だけを書き込む（見出しの行とほかのシートは変えない。.xlsm はマクロだけ外して .xlsx にする）
//   verifyOutput … 書き出したファイルを読み直し、見出しが元のままか・SKU と売価が同じかを照合する
//   autoRules … テンプレートの列から、書き込むルール（{sku} {title} {price} …）を作る
/* eslint-disable */
// @ts-nocheck
const uid = (p) => (p || '') + Math.random().toString(36).slice(2, 8) + (Date.now() % 46656).toString(36);
/* ---------- 出力行の組み立て ---------- */
const PRESETS = {
  new: { label: '新規SKUを登録', hint: '未登録の構成を全項目で出力。親が未登録なら親行も', who: 'new', kinds: null, parent: 'ifnew' },
  price: { label: '価格だけ更新', hint: '登録済みSKUの売価の列だけ', who: 'live', kinds: ['price'], parent: 'no' },
  regroup: { label: 'バリエーションを組み直す', hint: '親SKU・テーマ・バリエーション項目の値を出力。未登録の構成は全項目', who: 'all', kinds: ['variation'], parent: 'yes' },
  title: { label: 'タイトルだけ更新', hint: '登録済みSKUと親の商品名の列だけ', who: 'live', kinds: ['title'], parent: 'yes' },
  desc: { label: '説明文だけ更新', hint: '登録済みSKUの、箇条書き・商品のハイライト・商品説明の列だけ', who: 'live', kinds: ['desc'], parent: 'yes' },
  image: { label: '画像URLだけ更新', hint: '登録済みSKUの画像URLの列だけ', who: 'live', kinds: ['image'], parent: 'no' },
  all: { label: '全項目を出力', hint: '全SKUの全項目（在庫数は新規SKUのみ）', who: 'all', kinds: null, parent: 'yes' },
};
const KINDS = { core: '必須', title: 'タイトル', price: '価格', offer: '在庫', variation: 'バリエーション', image: '画像', desc: '説明文', attr: '属性' };

const ACT_RE = /^(?:::)?(record_action|update_delete)\b/;       // 出品アクションの列（新しい形式では ::record_action）
function autoRules(columns, existing, ctx) {
  const have = new Set((existing || []).map(r => r.field)); const out = [];
  const add = (col, tpl, kind, scope) => { if (!col || have.has(col.field)) return; have.add(col.field); out.push({ id: uid('u'), field: col.field, tpl, kind, scope }); };
  const find = (re, not) => columns.find(c => re.test(c.field) && !(not && not.test(c.field)));
  add(find(/^(contribution_sku|item_sku)\b/), '{sku}', 'core', 'both');
  add(find(ACT_RE), '{action}', 'core', 'both');
  add(find(/^(product_type|feed_product_type)\b/), '{productType}', 'core', 'both');
  add(find(/^item_name\b/), '{title}', 'title', 'both');
  add(find(/^brand(_name)?\b/), '{ブランド}', 'attr', 'both');
  const prices = columns.filter(c => /our_price.*value_with_tax$/.test(c.field) || /^standard_price$/.test(c.field));
  add(prices.find(c => /audience=ALL/i.test(c.field)) || prices.find(c => !/B2B/i.test(c.field)) || prices[0], '{price}', 'price', 'child');
  add(find(/^fulfillment_availability.*\.quantity$/) || find(/^quantity$/), '{qty}', 'offer', 'child');
  add(find(/^parentage_level\b/) || find(/^parent_child$/), '{parentage}', 'variation', 'both');
  add(find(/child_parent_sku_relationship.*parent_sku$/) || find(/^parent_sku$/), '{parentSku}', 'variation', 'child');
  add(find(/child_parent_sku_relationship.*child_relationship_type$/) || find(/^relationship_type$/), '{relType}', 'variation', 'child');
  add(find(/^variation_theme\b/), '{variationTheme}', 'variation', 'both');
  add(find(/^main_product_image_locator\b/) || find(/^main_image_url$/), '{img.MAIN}', 'image', 'both');
  for (let i = 1; i <= 8; i++) add(find(new RegExp('^other_product_image_locator_' + i + '\\b')) || find(new RegExp('^other_image_url' + i + '$')), '{img.PT0' + i + '}', 'image', 'child');
  // 説明文: 箇条書き1〜5、商品説明、商品のハイライト。購入者が見るのは子の文面なので、初期値は「子だけ」（親にも書くなら先頭の構成の文面を使う）
  for (let i = 1; i <= 5; i++) add(find(new RegExp('^bullet_point\\b.*#' + i + '\\.value$')) || find(new RegExp('^bullet_point' + i + '$')), '{bullet.' + i + '}', 'desc', 'child');
  add(find(/^product_description\b/), '{description}', 'desc', 'child');
  add(columns.find(c => !have.has(c.field) && (/highlight/i.test(c.field) || /ハイライト/.test(c.label || ''))), '{highlight}', 'desc', 'child');
  /* 選択肢が決まっている列・パーツから分かる列（新しい形式のテンプレート）。ctx = { lists: 列ごとの選択肢, names: { cpu, gpu, ram, ssd, os } = 台帳での項目名 } */
  const lists = (ctx && ctx.lists) || {}, nm = (ctx && ctx.names) || {};
  const opt = (col, re) => (col && lists[col.field] || []).find(x => re.test(x)) || '';
  let c = find(/product_id_type$/); if (c && opt(c, /GTIN\s*免除|GTIN\s*exempt/i)) add(c, opt(c, /GTIN\s*免除|GTIN\s*exempt/i), 'attr', 'both');      // JANのない商品
  c = find(/^condition_type\b/); if (c && opt(c, /^(新品|new)$/i)) add(c, opt(c, /^(新品|new)$/i), 'offer', 'child');
  c = find(/^fulfillment_availability.*fulfillment_channel_code$/); if (c && opt(c, /出品者出荷|^DEFAULT$|merchant/i)) add(c, opt(c, /出品者出荷|^DEFAULT$|merchant/i), 'offer', 'child');
  c = find(/^merchant_shipping_group\b/); if (c && (lists[c.field] || []).length === 1) add(c, lists[c.field][0], 'offer', 'child');
  if (ctx && ctx.pc) {
    add(find(/^model_number\b/), '{sku}', 'attr', 'child');
    add(find(/^part_number\b/), '{sku}', 'attr', 'child');      // メーカー型番: データ定義では必須の印がないが、Amazonのアップロードで求められる
    add(find(/^model_name\b/), '{シリーズ}', 'attr', 'both');
    if (nm.cpu) { add(find(/^cpu_model\b.*\.model_number\b.*value$/), '{' + nm.cpu + '}', 'attr', 'child'); add(find(/^cpu_model\b.*\.family\b[^.]*#1\.value$/), '{' + nm.cpu + '.ファミリー}', 'attr', 'child'); add(find(/^cpu_model\b.*\.manufacturer\b.*value$/), '{' + nm.cpu + '.メーカー}', 'attr', 'child'); add(find(/^cpu_model\b.*\.socket\b.*value$/), '{' + nm.cpu + '.ソケット}', 'attr', 'child'); }
    if (nm.gpu) { add(find(/^graphics_ram\b.*\.size\b[^.]*#1\.value$/), '{' + nm.gpu + '.容量}', 'attr', 'child'); add(find(/^graphics_ram\b.*\.size\b[^.]*#1\.unit$/), '{' + nm.gpu + '.容量単位}', 'attr', 'child'); }
    /* Amazonが実際に求めた列（条件付きで必須）: CPUの基本クロック、グラフィックメモリの種類 */
    if (nm.cpu) { const sv = find(/^cpu_model\b.*\.speed#1\.value$/), su = find(/^cpu_model\b.*\.speed#1\.unit$/); if (sv) { add(sv, '{' + nm.cpu + '.ベーススピード}', 'attr', 'child'); if (su) add(su, opt(su, /^GHz$/i) || 'GHz', 'attr', 'child'); } }
    if (nm.gpu) add(find(/^graphics_ram\b.*\.type\b[^.]*#1\.value$/), '{' + nm.gpu + '.規格}', 'attr', 'child');
    if (nm.gpu) add(find(/^graphics_description\b[^.]*#1\.value$/), '{' + nm.gpu + '.グラフィック種別}', 'attr', 'child');   // 専用 / 一体型。既定値の「専用」が内蔵グラフィックの構成にも付くのを防ぐ
    if (nm.ram) add(find(/^ram_memory\b.*\.technology\b[^.]*#1\.value$/), '{' + nm.ram + '.規格}', 'attr', 'child');
    if (nm.os) add(find(/^operating_system\b[^.]*#1\.value$/), '{' + nm.os + '.amazon}', 'attr', 'child');
    if (ctx.warranty) add(find(/^warranty_description\b[^.]*#1\.value$/), 'メーカー保証{保証}', 'attr', 'both');      // タイトルの「メーカー保証{保証}」と同じ内容にする
  }
  /* 参考価格: 0 = 参考価格なし（テンプレートの説明にある書き方）。求められる列なので、決めていなければ 0 を書く */
  c = find(/^list_price\b[^.]*#1\.value$/); if (c && (c.req === 'C' || c.req === 'R')) add(c, '0', 'offer', 'child');
  /* 必須の列になっている説明文は、親の行にも書く（先頭の構成の文面） */
  for (const r of out) if (r.kind === 'desc') { const col = columns.find(x => x.field === r.field); if (col && col.req === 'R') r.scope = 'both'; }
  return out;
}

/* ---------- バリエーションテーマと列 ---------- */
/* テーマ（COLOR/PROCESSOR_DESCRIPTION/…）の各項目は、列の項目名から作れる: ram_memory[..]#1.installed_size#1.value → RAM_MEMORY_INSTALLED_SIZE */
const fieldKey = (f) => String(f).replace(/\[[^\]]*\]/g, '').replace(/#\d+/g, '').replace(/\.(value|name)$/, '').replace(/\./g, '_').toUpperCase();
const THEME_KIND = { PROCESSOR_DESCRIPTION: 'cpu', CPU_MODEL_FAMILY: 'cpu', GRAPHICS_COPROCESSOR: 'gpu', GRAPHICS_DESCRIPTION: 'gpu', RAM_MEMORY_INSTALLED_SIZE: 'ram', COMPUTER_MEMORY_SIZE: 'ram',
  HARD_DISK_SIZE: 'ssd', MEMORY_STORAGE_CAPACITY: 'ssd', FLASH_MEMORY_INSTALLED_SIZE: 'ssd', COLOR: 'case', OPERATING_SYSTEM: 'os' };
const unitField = (columns, f) => { const u = String(f).replace(/\.value$/, '.unit'); return u !== f && columns.some(c => c.field === u) ? u : ''; };
/* → [{ attr, kind, field, label, unit }]（field が空 = その項目の列がテンプレートに見つからない） */
function themeCols(columns, theme) {
  const out = [];
  for (const attr of String(theme || '').split('/').map(x => x.trim()).filter(Boolean)) {
    const col = /^[A-Z0-9_]+$/.test(attr) ? columns.find(c => /\.value$/.test(c.field) && fieldKey(c.field) === attr) : null;
    /* 何のパーツの項目か。表にない名前は、含まれる語から決める */
    const kind = THEME_KIND[attr] || (/PROCESSOR|CPU/.test(attr) ? 'cpu' : /GRAPHICS|GPU/.test(attr) ? 'gpu' : /RAM_MEMORY|COMPUTER_MEMORY/.test(attr) ? 'ram' : /HARD_DISK|STORAGE|FLASH_MEMORY|SSD/.test(attr) ? 'ssd' : /^COLOU?R/.test(attr) ? 'case' : /OPERATING_SYSTEM/.test(attr) ? 'os' : '');
    out.push({ attr, kind, field: col ? col.field : '', label: col ? col.label : '', unit: col ? unitField(columns, col.field) : '' });
  }
  return out;
}
/* 項目（バリエーション項目・固定パーツのカテゴリ）が何のパーツか: cpu / gpu / ram / ssd / case / os */
function catKind(ix, catId) {
  if (['cpu', 'gpu', 'ram', 'ssd', 'case', 'os'].includes(catId)) return catId;
  const n = String((ix.cat[catId] || {}).name || '');
  return /CPU|プロセッサ/i.test(n) && !/クーラー/.test(n) ? 'cpu' : /グラ|GPU|ビデオ/i.test(n) ? 'gpu' : /メモリ|RAM/i.test(n) ? 'ram' : /SSD|HDD|ストレージ/i.test(n) ? 'ssd' : /ケース/.test(n) && !/ファン/.test(n) ? 'case' : /^OS$|オペレーティング/i.test(n) ? 'os' : '';
}
/* そのシリーズで、値が2つ以上ある項目（出品ONの構成で） */
function varyingAxes(series) {
  const en = (series.children || []).filter(c => c.enabled !== false);
  return (series.axes || []).filter(ax => new Set(en.map(c => c.sel[ax.id] + '|' + ((c.q || {})[ax.id] || ''))).size > 1);
}
/* 値の変わる項目にちょうど合うテーマを、良い順に返す（CPUは型番まで書ける PROCESSOR_DESCRIPTION、容量は HARD_DISK_SIZE を優先） */
function suggestThemes(ix, series, columns, themes) {
  /* 値の変わる項目のうち、Amazonに書く先のあるもの（CPU・グラボ・メモリ・SSD・ケース・OS）。マザーボードやクーラーのように書く先のない項目は、ほかの項目と一緒に変わる前提で数えない（重なりは出力の前に調べる） */
  const want = varyingAxes(series).map(ax => catKind(ix, ax.cat)).filter(Boolean); if (!want.length || new Set(want).size !== want.length) return [];
  const key = want.slice().sort().join(','); const out = [];
  for (const th of themes || []) {
    const cols = themeCols(columns, th); if (!cols.length || cols.some(c => !c.kind || !c.field)) continue;
    if (cols.map(c => c.kind).sort().join(',') !== key) continue;
    out.push({ theme: th, score: (/PROCESSOR_DESCRIPTION/.test(th) ? 2 : 0) + (/HARD_DISK_SIZE/.test(th) ? 1 : 0) + (/GRAPHICS_COPROCESSOR/.test(th) ? 1 : 0) });
  }
  return out.sort((a, b) => b.score - a.score).map(x => x.theme);
}
/* テーマに合わせて、項目ごとの書き込む列を決め直す。テーマにない項目は「書き込まない」にする → { used: [{attr, axis}], missing: [attr] } */
function applyTheme(ix, series, columns, theme) {
  const cols = themeCols(columns, theme); const vary = new Set(varyingAxes(series).map(a => a.id)); const taken = new Set(), used = [], missing = [], left = [];
  /* ① すでにその列を書くことになっている項目はそのまま　② 残りは、パーツの種類が合う項目（値の変わるものを先に）へ */
  for (const c of cols) { const ax = c.field && series.axes.find(a => !taken.has(a.id) && a.column === c.field); if (ax) { taken.add(ax.id); used.push({ attr: c.attr, axis: ax.name }); } else left.push(c); }
  for (const c of left) {
    const cand = series.axes.filter(ax => !taken.has(ax.id) && c.kind && catKind(ix, ax.cat) === c.kind).sort((a, b) => (vary.has(b.id) ? 1 : 0) - (vary.has(a.id) ? 1 : 0));
    if (!c.field || !cand.length) { missing.push(c.attr); continue; }
    const ax = cand[0]; taken.add(ax.id); ax.column = c.field; ax.colTpl = ''; used.push({ attr: c.attr, axis: ax.name });
  }
  /* テーマの項目の列がすべて分かったときだけ、テーマにない項目を「書き込まない」にする（分からない項目があるうちは、いまの割り当てを残す） */
  if (cols.length && cols.every(c => c.field)) for (const ax of series.axes) if (!taken.has(ax.id)) ax.column = '';
  return { used, missing };
}
/* テンプレートに最初から入っていた値を、その列に書くか。自分で決めていなければ、構成で変わる値（CPUの速度・グラフィックメモリの種類）だけ書かない */
const PART_VARY_RE = /^(cpu_model\b.*\.speed(_maximum)?\b[^.]*#1\.(value|unit)|graphics_ram\b.*\.type\b[^.]*#1\.value|processor_description\b|graphics_coprocessor\b)/;
const OFFER_RE = /^(purchasable_offer|fulfillment_availability|merchant_shipping_group|condition_type|condition_note|list_price|skip_offer|merchant_release_date|max_order_quantity|gift_options|product_tax_code|main_offer_image_locator|other_offer_image_locator|optional_payment_type_exclusion|supplemental_condition_information)\b/;
function defaultOn(tpl, field) { const m = tpl && tpl.defMode && tpl.defMode[field]; return m === 'on' ? true : m === 'off' ? false : !PART_VARY_RE.test(field); }
const listNorm = (t) => String(t == null ? '' : t).normalize('NFKC').toLowerCase().replace(/[\s　_\-]+/g, '');


/* ---------- XLSX（Amazonのテンプレート）読み書き ---------- */
const xmlUnesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&')
  .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => { const c = parseInt(h, 16); return c < 32 ? (c === 10 || c === 13 || c === 9 ? String.fromCharCode(c) : '') : m; });
const xmlEsc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrsOf = (tag) => { const o = {}; String(tag).replace(/([\w:.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (m, k, a, b) => { o[k] = xmlUnesc(a != null ? a : b); return m; }); return o; };
const colIdx = (ref) => { let n = 0; for (const ch of String(ref).replace(/[^A-Za-z]/g, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const colName = (i) => { let s = ''; i = i + 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = (i - m - 1) / 26; } return s; };
const T_RE = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;

async function zipText(zip, path) { const f = zip.file(path); return f ? await f.async('string') : null; }
function parseSst(xml) {
  const out = []; if (!xml) return out;
  const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g; let m;
  while ((m = re.exec(xml))) {
    const body = (m[1] || '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    let t = ''; body.replace(T_RE, (mm, x) => { t += xmlUnesc(x || ''); return mm; });
    out.push(t);
  }
  return out;
}
function parseSheet(xml, sst) {
  const open = xml.match(/<sheetData\b[^>]*?(\/?)>/);
  if (!open) return null;
  const rows = new Map(); let maxCol = 0;
  if (open[1] !== '/') {
    const from = open.index + open[0].length, to = xml.indexOf('</sheetData>', from);
    const body = xml.slice(from, to < 0 ? xml.length : to);
    const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g; let m, auto = 0;
    while ((m = rowRe.exec(body))) {
      const a = attrsOf(m[1]); const rn = a.r ? +a.r : auto + 1; auto = rn; const cells = new Map();
      if (m[2]) {
        const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g; let c, ci = -1;
        while ((c = cRe.exec(m[2]))) {
          const ca = attrsOf(c[1]); ci = ca.r ? colIdx(ca.r) : ci + 1; const inner = c[2] || ''; let val = '';
          if (ca.t === 'inlineStr') inner.replace(T_RE, (mm, x) => { val += xmlUnesc(x || ''); return mm; });
          else { const v = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/); if (v) { val = xmlUnesc(v[1]); if (ca.t === 's') val = sst[+val] != null ? sst[+val] : ''; } }
          if (val !== '') { cells.set(ci, val); if (ci > maxCol) maxCol = ci; }
        }
      }
      rows.set(rn, cells);
    }
  }
  return { rows, maxCol };
}
async function openBook(JSZip, buf) {
  let zip;
  try { zip = await JSZip.loadAsync(buf); } catch (e) { throw new Error('Excelブック（.xlsx / .xlsm）として開けません'); }
  const wbXml = await zipText(zip, 'xl/workbook.xml');
  if (!wbXml) throw new Error('Excelブック（.xlsx / .xlsm）として開けません');
  const relXml = (await zipText(zip, 'xl/_rels/workbook.xml.rels')) || '';
  const rels = {};
  relXml.replace(/<Relationship\b[^>]*>/g, (tag) => { const a = attrsOf(tag); rels[a.Id] = { target: a.Target || '', type: a.Type || '' }; return tag; });
  const resolve = (t) => t.charAt(0) === '/' ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
  const sheets = [];
  wbXml.replace(/<sheet\b[^>]*>/g, (tag) => {
    const a = attrsOf(tag); const ridKey = Object.keys(a).find(k => /:id$/i.test(k)); const rel = rels[a[ridKey]];
    if (rel) sheets.push({ name: a.name, path: resolve(rel.target), hidden: !!a.state && a.state !== 'visible' });
    return tag;
  });
  const sstRel = Object.values(rels).find(r => /\/sharedStrings$/.test(r.type));
  const sstPath = sstRel ? resolve(sstRel.target) : 'xl/sharedStrings.xml';
  const sstXml = await zipText(zip, sstPath);
  const ct = (await zipText(zip, '[Content_Types].xml')) || '';
  return { zip, sheets, sst: parseSst(sstXml), sstPath: sstXml != null ? sstPath : null, isMacro: /macroEnabled/i.test(ct) || !!zip.file('xl/vbaProject.bin') };
}
function detectHeader(parsed) {
  const rows = parsed.rows; const cell = (r, c) => { const x = rows.get(r); return x ? (x.get(c) || '') : ''; };
  const looksAttr = (rn) => { const r = rows.get(rn); if (!r) return 0; let n = 0, hit = 0; for (const v of r.values()) { n++; if (/^[a-z][a-z0-9_]*(\[|#|$)/.test(v)) hit++; } return (n >= 3 && hit / n > 0.8) ? hit : 0; };
  let attributeRow = null, labelRow = null, dataRow = null; const settings = {};
  const a1 = cell(1, 0);
  if (/^settings=/i.test(a1)) {
    for (const kv of a1.replace(/^settings=/i, '').split('&')) { const i = kv.indexOf('='); if (i > 0) { try { settings[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { settings[kv.slice(0, i)] = kv.slice(i + 1); } } }
    attributeRow = +settings.attributeRow || null; labelRow = +settings.labelRow || null; dataRow = +settings.dataRow || null;
  }
  if (!attributeRow || !looksAttr(attributeRow)) {
    attributeRow = null; labelRow = null; dataRow = null;
    for (let rn = 1; rn <= 30 && !attributeRow; rn++) { const r = rows.get(rn); if (r && [...r.values()].some(v => /^(contribution_sku#|item_sku$|sku$)/.test(v)) && looksAttr(rn)) attributeRow = rn; }
    for (let rn = 1; rn <= 30 && !attributeRow; rn++) if (looksAttr(rn)) attributeRow = rn;
    if (!attributeRow) return null;
  }
  if (!labelRow || labelRow >= attributeRow) labelRow = attributeRow > 1 ? attributeRow - 1 : null;
  if (!dataRow || dataRow <= attributeRow) dataRow = attributeRow + 1;
  const groupRow = (labelRow && labelRow > 1 && !/^settings=|^TemplateType=/i.test(cell(labelRow - 1, 0))) ? labelRow - 1 : null;
  const cols = []; let group = '';
  const ar = rows.get(attributeRow); const maxC = Math.max(...ar.keys());
  for (let c = 0; c <= maxC; c++) {
    if (groupRow) { const g = cell(groupRow, c); if (g) group = g; }
    const field = ar.get(c); if (!field) continue;
    cols.push({ c, field: field.trim(), label: labelRow ? cell(labelRow, c).trim() : '', group });
  }
  const existing = [];
  for (const [rn, cells] of rows) if (rn >= dataRow && cells.size) existing.push({ rn, cells });
  existing.sort((x, y) => x.rn - y.rn);
  return { attributeRow, labelRow, dataRow, settings, columns: cols, existing, maxCol: Math.max(parsed.maxCol, maxC) };
}
async function readTemplate(JSZip, buf, fileName) {
  const book = await openBook(JSZip, buf);
  const score = (s) => /^(template|テンプレート)$/i.test(s.name) ? 2 : /template|テンプレ/i.test(s.name) ? 1 : 0;
  const order = book.sheets.slice().sort((a, b) => score(b) - score(a));
  let info = null, sheet = null;
  for (const sh of order) {
    const xml = await zipText(book.zip, sh.path); if (!xml) continue;
    const parsed = parseSheet(xml, book.sst); if (!parsed) continue;
    const h = detectHeader(parsed);
    if (h && h.columns.length >= 3) { info = h; sheet = sh; break; }
  }
  if (!info) throw new Error('項目名の行（contribution_sku や item_sku の並ぶ行）が見つかりません。Amazonの在庫ファイルテンプレートを選んでください');
  /* ほかのシートから読むもの（新しい形式のテンプレート）:
     ① 選択肢: 項目名が横に並ぶ行を持つシート（Dropdown Lists）。その下に、列ごとの選択肢が縦に並ぶ
     ② 必須かどうか: 「フィールド名」「必須ですか?」の見出しを持つシート（データ定義）
     ③ 古い形式・予備: 行ごとに「ラベル, 値, 値…」と並ぶシート（推奨値 / 有効な値） */
  const fieldSet = new Set(info.columns.map(c => c.field));
  const lists = {}, reqOf = {}, valid = [];
  for (const sh of book.sheets) {
    if (sh === sheet) continue;
    const sx = await zipText(book.zip, sh.path); if (!sx) continue;
    const p = parseSheet(sx, book.sst); if (!p) continue;
    let listHead = 0, defHead = 0, fcol = -1, rcol = -1;
    for (let rn = 1; rn <= 6 && !listHead && !defHead; rn++) {
      const r = p.rows.get(rn); if (!r) continue;
      let hit = 0; for (const v of r.values()) if (fieldSet.has(v)) hit++;
      if (hit >= 5) { listHead = rn; break; }
      for (const [c, v] of r) { if (/^(フィールド名|field ?name)$/i.test(String(v).trim())) fcol = c; else if (/必須|required/i.test(v)) rcol = c; }
      if (fcol >= 0 && rcol >= 0) defHead = rn; else { fcol = -1; rcol = -1; }
    }
    if (listHead) {
      const head = p.rows.get(listHead); const colField = new Map();
      for (const [c, v] of head) if (fieldSet.has(v) && !lists[v]) { colField.set(c, v); lists[v] = []; }
      for (const [rn, cells] of p.rows) { if (rn <= listHead) continue; for (const [c, v] of cells) { const f = colField.get(c); if (f) lists[f].push(v); } }
      continue;
    }
    if (defHead) {
      for (const [rn, cells] of p.rows) {
        if (rn <= defHead) continue; const f = cells.get(fcol), q = String(cells.get(rcol) || ''); if (!f) continue;
        reqOf[f] = /条件付|conditional/i.test(q) ? 'C' : /^必須$|^required$/i.test(q.trim()) ? 'R' : /推奨|recommended|preferred/i.test(q) ? 'P' : '';
      }
      continue;
    }
    if (!/valid|有効|推奨値|選択肢/i.test(sh.name)) continue;
    for (const cells of p.rows.values()) { if (cells.size < 2) continue; valid.push([...cells.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1])); }
  }
  for (const c of info.columns) { const q = reqOf[c.field]; if (q) c.req = q; }
  /* Excelが「一覧以外は受け付けない」としている列（入力規則）。値が選択肢にないときの注意に使う */
  const strict = {};
  { const tx = await zipText(book.zip, sheet.path); const byC = new Map(info.columns.map(c => [c.c, c.field]));
    (tx || '').replace(/<dataValidation\b([^>]*)>/g, (tag, at) => { const a = attrsOf(at); if (a.type === 'list' && a.showErrorMessage === '1' && a.sqref) { const m = String(a.sqref).match(/^([A-Z]+)(\d+)/); if (m && +m[2] >= info.dataRow) { const f = byC.get(colIdx(m[1] + '1')); if (f) strict[f] = true; } } return tag; }); }
  /* データ行に最初から入っている値。SKUのない行は、Amazon側で設定した既定値（プリファレンスプロファイル）がテンプレートに入ったもの */
  const skuC = info.columns.find(c => /^(contribution_sku|item_sku)\b/.test(c.field));
  let defaults = null; const first = info.existing[0];
  if (first && skuC && !first.cells.get(skuC.c)) { defaults = {}; const byC = new Map(info.columns.map(c => [c.c, c.field])); for (const [c, v] of first.cells) { const f = byC.get(c); if (f && v !== '') defaults[f] = v; } }
  const fp = info.columns.map(c => c.field).join('|');
  let h = 0; for (let i = 0; i < fp.length; i++) h = (h * 31 + fp.charCodeAt(i)) | 0;
  return Object.assign(info, {
    fileName: fileName || '', sheetName: sheet.name, sheetPath: sheet.path, sstPath: book.sstPath, sstCount: book.sst.length,
    isMacro: book.isMacro, valid, lists, strict, defaults, filled: info.existing.filter(e => skuC && e.cells.get(skuC.c)).length,
    fp: 'f' + (h >>> 0).toString(36) + '-' + info.columns.length, sheetNames: book.sheets.map(s => s.name),
  });
}
function validFor(tpl, col) {
  if (!tpl || !col) return [];
  if (tpl.lists && tpl.lists[col.field] && tpl.lists[col.field].length) return tpl.lists[col.field].slice(0, 3000);
  if (!tpl.valid) return [];
  const base = col.field.replace(/[\[#].*$/, ''); const out = [];
  for (const row of tpl.valid) {
    const i = row.slice(0, 4).findIndex(x => x === col.label || x === col.field || (col.label && x.indexOf(col.label + ' - ') === 0) || x.indexOf('[' + base + ']') >= 0 || x === base);
    if (i < 0) continue;
    for (const x of row.slice(i + 1)) if (x && !out.includes(x)) out.push(x);
  }
  return out.slice(0, 200);
}
function guessStrings(tpl, cur) {
  const s = Object.assign({ create: '', update: '', del: '', parent: '', child: '', rel: '' }, cur || {});
  const col = (re) => tpl.columns.find(c => re.test(c.field));
  const pick = (opts, re, not) => opts.find(o => re.test(o) && !(not && not.test(o))) || '';
  const act = col(ACT_RE), par = col(/^parentage_level\b|^parent_child$/), rel = col(/child_relationship_type$|^relationship_type$/);
  const oldStyle = tpl.columns.some(c => c.field === 'item_sku');
  const av = validFor(tpl, act), pv = validFor(tpl, par), rv = validFor(tpl, rel);
  if (!s.create) s.create = pick(av, /full|完全|作成|create|^update$/i, /partial|部分/i) || (oldStyle ? 'Update' : '');
  if (!s.update) s.update = pick(av, /partial|部分|edit|編集/i, /delete|削除/i) || (oldStyle ? 'PartialUpdate' : '');
  if (!s.del) s.del = pick(av, /delete|削除/i, /partial|部分/i) || (oldStyle ? 'Delete' : '');
  if (!s.parent) s.parent = pick(pv, /^parent$|^親/i) || (oldStyle ? 'parent' : '');
  if (!s.child) s.child = pick(pv, /^child$|^子/i) || (oldStyle ? 'child' : '');
  if (!s.rel) s.rel = pick(rv, /variation|バリエーション/i) || (oldStyle ? 'variation' : '');
  return s;
}
/* rows: [Map(列番号 → 文字列|数値)] をデータ開始行から書き込む。見出し行と他のシートは一切変更しない */
async function writeTemplate(JSZip, buf, info, rows) {
  const zip = await JSZip.loadAsync(buf);
  let xml = await zipText(zip, info.sheetPath);
  if (xml == null) throw new Error('テンプレートのシートが見つかりません');
  let sstXml = info.sstPath ? await zipText(zip, info.sstPath) : null;
  const useSst = !!sstXml && /<sst\b/.test(sstXml);
  const added = new Map(), addList = []; let strRefs = 0;
  const sidx = (s) => { let i = added.get(s); if (i == null) { i = info.sstCount + addList.length; added.set(s, i); addList.push(s); } return i; };
  let rn = info.dataRow, maxCol = info.maxCol || 0;
  let rowXml = '';
  for (const cellsMap of rows) {
    const cs = [...cellsMap.entries()].filter(e => e[1] !== '' && e[1] != null).sort((a, b) => a[0] - b[0]);
    const r = rn++; rowXml += '<row r="' + r + '">';
    for (const [c, v] of cs) {
      if (c > maxCol) maxCol = c; const ref = colName(c) + r;
      if (typeof v === 'number' && Number.isFinite(v)) rowXml += '<c r="' + ref + '"><v>' + v + '</v></c>';
      else if (useSst) { rowXml += '<c r="' + ref + '" t="s"><v>' + sidx(String(v)) + '</v></c>'; strRefs++; }
      else rowXml += '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
    }
    rowXml += '</row>';
  }
  const open = xml.match(/<sheetData\b[^>]*?(\/?)>/);
  if (!open) throw new Error('テンプレートのシートを書き換えられません');
  const start = open.index, afterOpen = start + open[0].length; let body = '', tail;
  if (open[1] === '/') tail = xml.slice(afterOpen);
  else { const end = xml.indexOf('</sheetData>', afterOpen); body = xml.slice(afterOpen, end); tail = xml.slice(end + 12); }
  let kept = ''; const rowRe = /<row\b([^>]*?)(?:\/>|>[\s\S]*?<\/row>)/g; let m, auto = 0;
  while ((m = rowRe.exec(body))) { const a = attrsOf(m[1]); const r = a.r ? +a.r : auto + 1; auto = r; if (r < info.dataRow) kept += m[0]; }
  xml = xml.slice(0, start) + '<sheetData>' + kept + rowXml + '</sheetData>' + tail;
  xml = xml.replace(/<dimension\b[^>]*\/>/, '<dimension ref="A1:' + colName(maxCol) + Math.max(info.dataRow - 1, rn - 1) + '"/>');
  zip.file(info.sheetPath, xml, { createFolders: false });      // フォルダの項目を増やさない（元のファイルと同じ並びのまま）
  if (useSst && addList.length) {
    const si = addList.map(s => '<si><t xml:space="preserve">' + xmlEsc(s) + '</t></si>').join('');
    if (/<sst\b[^>]*\/>/.test(sstXml)) sstXml = sstXml.replace(/<sst\b([^>]*)\/>/, (mm, a) => '<sst' + a + '>' + si + '</sst>');
    else sstXml = sstXml.replace(/<\/sst>\s*$/, si + '</sst>');
    sstXml = sstXml.replace(/<sst\b[^>]*>/, (tag) => tag.replace(/\buniqueCount="(\d+)"/, (mm, n) => 'uniqueCount="' + (+n + addList.length) + '"').replace(/\bcount="(\d+)"/, (mm, n) => 'count="' + (+n + strRefs) + '"'));
    zip.file(info.sstPath, sstXml, { createFolders: false });
  }
  if (info.isMacro) { // .xlsm → .xlsx（マクロ部分だけ外す。シートの内容は同じ）
    let ct = await zipText(zip, '[Content_Types].xml');
    if (ct) {
      ct = ct.replace(/application\/vnd\.ms-excel\.(sheet|template)\.macroEnabled\.main\+xml/g, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml')
        .replace(/<Override\b[^>]*vbaProject[^>]*\/>/gi, '').replace(/<Default\b[^>]*application\/vnd\.ms-office\.vbaProject[^>]*\/>/gi, '');
      zip.file('[Content_Types].xml', ct, { createFolders: false });
    }
    const relPath = 'xl/_rels/workbook.xml.rels'; const rel = await zipText(zip, relPath);
    if (rel && /vbaProject/i.test(rel)) zip.file(relPath, rel.replace(/<Relationship\b[^>]*vbaProject[^>]*\/>/gi, ''), { createFolders: false });
    for (const name of Object.keys(zip.files)) if (/^xl\/(_rels\/)?vbaProject[^/]*$/i.test(name)) zip.remove(name);
  }
  return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
/* 出力したファイルを読み直し、見出しが元のままか・SKUと売価がアプリの値と一致するかを照合 */
async function verifyOutput(JSZip, outBuf, info, expected, skuCol, priceCol) {
  const back = await readTemplate(JSZip, outBuf, '');
  const res = { ok: true, headerOk: true, rows: expected.length, priced: 0, mismatches: [] };
  if (back.columns.length !== info.columns.length || back.columns.some((c, i) => c.field !== info.columns[i].field || c.c !== info.columns[i].c) || back.dataRow !== info.dataRow) { res.headerOk = false; res.ok = false; }
  const byRow = new Map(back.existing.map(e => [e.rn, e.cells]));
  if (back.existing.length !== expected.length) { res.ok = false; res.mismatches.push({ sku: '', why: '行数が違う（期待 ' + expected.length + ' / 実際 ' + back.existing.length + '）' }); }
  expected.forEach((e, i) => {
    const cells = byRow.get(info.dataRow + i) || new Map();
    const sku = skuCol != null ? (cells.get(skuCol) || '') : '';
    if (skuCol != null && sku !== e.sku) { res.ok = false; res.mismatches.push({ sku: e.sku, why: 'SKU列の値が違う: ' + sku }); return; }
    if (priceCol != null) {
      const got = cells.get(priceCol);
      if (e.price != null) { res.priced++; if (got == null || Number(got) !== e.price) { res.ok = false; res.mismatches.push({ sku: e.sku, why: '売価が違う: 期待 ' + e.price + ' / 実際 ' + (got == null ? '空' : got) }); } }
      else if (got != null && got !== '') { res.ok = false; res.mismatches.push({ sku: e.sku, why: '売価を出さない行に値がある: ' + got }); }
    }
  });
  return res;
}


export const NA_RE = /^\s*(n\s*\/\s*a|n\.a\.?|na|none|null|なし|無し)\s*$/i;
export { PRESETS, KINDS, ACT_RE, autoRules, themeCols, unitField, fieldKey, defaultOn, OFFER_RE, PART_VARY_RE, listNorm, readTemplate, writeTemplate, verifyOutput, validFor, guessStrings, colName, colIdx };
