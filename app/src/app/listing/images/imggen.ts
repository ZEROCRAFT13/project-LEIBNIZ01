// 出品台帳の商品画像を「型（HTML）＋データ」から 1600×1600 で描く（台帳の imggen.js をそのまま移したもの。画面＝ブラウザで動く）。
//   描き方：HTML を SVG の foreignObject に入れて canvas に写す。フォントと写真は data: で埋め込む（SVG の中からは外のファイルを読めない）
//   フォントの読み込みだけ、基幹システムの配り方（public/listing-fonts）に合わせた
/* eslint-disable */
// @ts-nocheck
const IMG_IMPL = (() => {
  const S = 1600, PAD = 112, INK = '#0b0f0d', GRAY = '#5c6360', LINE = '#d7dbd9';
  const FD = "'Bai Jamjuree','Noto Sans JP',sans-serif", FB = "'Noto Sans JP',sans-serif";
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = {
    h1: `margin:0;font-family:${FD};font-weight:700;font-size:76px;line-height:1.38;letter-spacing:.02em;color:${INK};font-feature-settings:'palt' 1`,
    h2: `margin:0;font-family:${FD};font-weight:700;font-size:48px;line-height:1.45;letter-spacing:.02em;color:${INK};font-feature-settings:'palt' 1`,
    body: `margin:0;font-family:${FB};font-weight:400;font-size:34px;line-height:1.7;letter-spacing:.04em;color:${GRAY}`,
    label: `font-family:${FB};font-weight:700;font-size:28px;letter-spacing:.06em;color:${GRAY}`,
    num: `font-family:${FD};font-weight:700;letter-spacing:-.01em;color:${INK};line-height:1`,
    note: `margin:0;font-family:${FB};font-weight:400;font-size:26px;line-height:1.6;letter-spacing:.04em;color:${GRAY}`,
  };
  const board = (bg, inner) => `<div style="position:relative;width:${S}px;height:${S}px;overflow:hidden;background:${bg};color:${INK};font-family:${FB};font-weight:400;letter-spacing:.04em;line-height:1.7">${inner}</div>`;
  const lines = (list, style) => `<h2 style="${T.h1};${style || ''}">${(list || []).filter(l => l != null && l !== '').map(l => `<span style="display:block">${esc(l)}</span>`).join('')}</h2>`;
  const img = (src, style) => src ? `<img src="${esc(src)}" alt="" style="${style};display:block"/>` : '';
  const fit = (min) => ` data-fit="${min || 0.6}"`;      // はみ出すときは、この倍率まで文字を縮める（折り返さない）

  const TPL = {
    /* 01 メイン: 白背景に商品だけ */
    main: (d) => { const n = d.size || d.height || 1430; return board('#ffffff', img(d.product, `position:absolute;left:${(S - n) / 2}px;top:${(S - n) / 2}px;width:${n}px;height:${n}px;object-fit:contain`)); },

    /* 02 ヒーロー: シリーズ名を右端に縦置き、見出し左上、主要構成の表 */
    hero: (d) => board('#ffffff',
      `<div data-fitv="0.5" style="position:absolute;font-family:${FD};font-weight:700;font-size:380px;line-height:1;letter-spacing:-.04em;color:#e6e9e7;white-space:nowrap;right:-30px;top:0;height:${S}px;writing-mode:vertical-rl;display:flex;align-items:center">${esc(d.series)}</div>` +
      /* 写真の枠: 大きさは scale（%）。幅は左下の表に、高さは見出しにかからない範囲まで（写真は右下に寄せる） */
      (() => { const k = (d.scale || 100) / 100, R = 110, B = 120; const w = Math.min(960 * k, S - R - (PAD + 400 + 48)), hh = Math.min(1080 * k, S - B - 300);
        return img(d.product, `position:absolute;right:${R}px;bottom:${B}px;width:${Math.round(w)}px;height:${Math.round(hh)}px;object-fit:contain;object-position:right bottom`); })() +
      `<div data-hit="見出しと表" style="position:absolute;left:${PAD}px;top:${PAD}px">${lines(d.lines, 'font-size:96px')}${img(d.logo, 'height:52px;width:auto;margin-top:48px')}</div>` +
      `<div data-hit="見出しと表" style="position:absolute;left:${PAD}px;bottom:200px;width:400px;border-top:3px solid ${INK}">` +
      (d.rows || []).map(([k, v]) => `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:22px 0;border-bottom:1px solid ${LINE}"><span style="${T.label};white-space:nowrap">${esc(k)}</span><span${fit(0.55)} style="${T.num};font-size:36px;white-space:nowrap">${esc(v)}</span></div>`).join('') +
      `</div>`),

    /* 03 CPU: 左の黒い列に型番・見出し・仕様の表、右に縦長の写真 */
    cpu: (d) => {
      const c = Object.assign({ w: 840, h: S, cx: 420, cy: 820, k: 1.35, left: 760, top: 0 }, d.crop || {});
      const p = Object.assign({ x: 50, y: 50, z: 1 }, d.pos || {});
      const photo = d.crop ? img(d.photo, `position:absolute;left:${c.cx - 785 * c.k}px;top:${c.cy - 1010 * c.k}px;width:${1600 * c.k}px;height:${1600 * c.k}px`)
        : img(d.photo, `position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;object-position:${p.x}% ${p.y}%;transform:scale(${Math.max(1, p.z)});transform-origin:${p.x}% ${p.y}%`);
      const CK = { ink: '#ffffff', sub: '#b9c0bd', lab: '#9ba3a0', line: '#2c3330' };
      return board(INK,
        `<div style="position:absolute;width:${c.w}px;height:${c.h}px;overflow:hidden;background:#000;left:${c.left}px;top:${c.top}px">` +
        photo + `</div>` +
        `<div data-hit="文章とロゴ" style="position:absolute;left:${PAD}px;top:${PAD}px;width:584px">` +
        `<div style="${T.num};font-size:30px;font-weight:600;color:${CK.sub}">${esc(d.model)}</div>` +
        `<div${fit(0.5)} style="${T.num};font-size:156px;color:${CK.ink};margin-top:18px;line-height:.95;white-space:nowrap">${(d.num || []).map(esc).join('<br/>')}</div>` +
        lines(d.h, `font-size:46px;color:${CK.ink};margin-top:56px`) +
        (d.body ? `<p style="${T.body};color:${CK.sub};font-size:30px;margin-top:24px">${esc(d.body)}</p>` : '') +
        `<div style="border-top:3px solid ${CK.ink};margin-top:44px">` +
        (d.specs || []).map(([k, v]) => `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:24px;padding:18px 0;border-bottom:1px solid ${CK.line}"><span style="${T.label};font-size:26px;color:${CK.lab};white-space:nowrap">${esc(k)}</span><span${fit(0.6)} style="font-family:${FD};font-weight:700;font-size:30px;color:${CK.ink};white-space:nowrap">${esc(v)}</span></div>`).join('') +
        `</div>` +
        (d.note ? `<p style="${T.note};color:${CK.lab};margin-top:20px;font-size:24px">${esc(d.note)}</p>` : '') +
        `</div>` +
        `<div data-hit="文章とロゴ" style="position:absolute;left:${PAD}px;bottom:64px;display:flex;align-items:center">${img(d.logoDark, 'height:30px;width:auto')}</div>`);
    },

    /* 04 GPU: 実測fpsの横棒グラフ。144Hz／240Hz の基準線つき */
    gpu: (d) => {
      const W = S - PAD * 2; const games = (d.games || []).filter(g => g && g.game && g.fps > 0);
      const max = d.max || Math.max(540, ...games.map(g => g.fps * 1.08)); const x = (v) => Math.round((v / max) * W);
      const bar = d.bar || 'linear-gradient(90deg,#14a84a 0%,#8fd61e 100%)';
      return board(INK,
        img(d.photo, `position:absolute;left:0;top:0;width:${S}px;height:${S}px;object-fit:cover`) +
        `<div style="position:absolute;left:0;top:0;right:0;bottom:0;background:#000000;opacity:.75"></div>` +
        `<div style="position:absolute;left:${PAD}px;top:${PAD + 20}px;right:${PAD}px">` +
        `<div style="${T.num};font-size:95px;font-weight:600;line-height:1;color:#b9c0bd">${esc(d.brand)}</div>` +
        `<h2 style="${T.h1};margin-top:16px;color:#ffffff;display:flex;align-items:baseline;gap:28px;white-space:nowrap"><span${fit(0.5)} style="font-family:${FD};font-size:136px;line-height:1;letter-spacing:-.01em">${esc(d.name)}</span><span>${esc(d.suffix == null ? '搭載' : d.suffix)}</span></h2>` +
        `</div>` +
        `<div data-hit="グラフと注記" style="position:absolute;left:${PAD}px;top:580px;width:${W}px;height:${games.length >= 3 ? 700 : Math.max(1, games.length) * 220 + 40}px">` +
        (d.hz || [144, 240]).filter(hz => hz < max).map(hz => `<div style="position:absolute;left:${x(hz)}px;top:0;bottom:0;border-left:2px dashed #6f7874"><span style="position:absolute;bottom:-44px;left:12px;${T.label};font-size:30px;white-space:nowrap;color:#b9c0bd">${esc(hz)}Hz</span></div>`).join('') +
        games.slice(0, 3).map((g, i) => `<div style="position:absolute;left:0;right:0;top:${60 + i * 220}px">` +
          `<div style="display:flex;align-items:baseline;gap:20px;white-space:nowrap"><span style="font-family:${FD};font-weight:700;font-size:42px;color:#ffffff">${esc(g.game)}</span><span style="${T.label};font-size:31px;font-weight:500;color:#b9c0bd">${esc(g.cond)}</span></div>` +
          `<div style="margin-top:18px;width:${Math.max(x(g.fps), 230)}px;height:100px;background:${bar};display:flex;align-items:center;justify-content:flex-end;padding-right:24px"><span style="${T.num};font-size:64px;font-weight:700;color:${INK}">${esc(g.fps)}</span><span style="${T.num};font-size:26px;font-weight:600;margin-left:8px;align-self:flex-end;margin-bottom:26px;color:${INK}">fps</span></div>` +
          `</div>`).join('') +
        `</div>` +
        `<div data-hit="グラフと注記" style="position:absolute;left:${PAD}px;right:360px;bottom:60px;display:flex;flex-direction:column;gap:4px">${(d.notes || []).filter(Boolean).map(n => `<p${fit(0.7)} style="${T.note};font-size:22px;color:#b9c0bd;white-space:nowrap">${esc(n)}</p>`).join('')}</div>` +
        img(d.logoDark, `position:absolute;right:${PAD}px;bottom:64px;height:30px;width:auto`));
    },

    /* 07 スペック: 型番を大きく、全パーツを表で */
    spec: (d) => {
      const F = `font-family:${FD};font-weight:500;font-size:31px;letter-spacing:.02em`;
      return board('#ffffff',
        `<div style="position:absolute;left:${PAD}px;top:${PAD}px;right:${PAD}px"><div${fit(0.5)} style="${T.num};font-size:120px;letter-spacing:-.01em;white-space:nowrap">${esc(d.model)}</div><h2 style="${T.h2};margin-top:20px">${esc(d.title || '製品詳細スペック')}</h2></div>` +
        `<div data-hit="表と注記" style="position:absolute;left:${PAD}px;right:${PAD}px;top:392px;border-top:3px solid ${INK}">` +
        (d.rows || []).filter(r => r && r[1] != null && r[1] !== '').map(([k, v, sub]) => `<div style="display:grid;grid-template-columns:260px minmax(0,1fr);align-items:center;gap:24px;min-height:64px;border-bottom:1px solid ${LINE}"><span style="${T.label};white-space:nowrap">${esc(k)}</span>` +
          (sub ? `<div style="display:flex;flex-direction:column;gap:6px;padding:18px 0"><span${fit(0.6)} style="${F};white-space:nowrap">${esc(v)}</span><span style="${T.note};font-size:24px">${esc(sub)}</span></div>` : `<span${fit(0.6)} style="${F};white-space:nowrap">${esc(v)}</span>`) + `</div>`).join('') +
        `</div>` +
        `<p data-hit="表と注記" style="${T.note};font-size:24px;letter-spacing:.02em;position:absolute;left:${PAD}px;right:${PAD - 40}px;bottom:56px">${(d.notes || []).filter(Boolean).map(n => `<span style="display:block">${esc(n)}</span>`).join('')}</p>`);
    },
  };

  /* ---------- フォント ----------
     public/listing-fonts（npm run dev・build の前に scripts/listing-fonts.mjs が作る）。manifest.json ＝ 書体ごとの「部分 → 文字の範囲」。
     画像に出てくる文字が入っている部分だけを、画面（幅を測るため）と SVG（描くため）の両方に同じ data: で渡す */
  let MAN = null; const BASE = '/listing-fonts/'; const cpMap = new Map(), files = new Map(), faces = new Map();
  const fontErr = () => new Error('画像用のフォントを読み込めませんでした（通信を確かめて、もう一度お試しください）');
  async function loadFonts() {
    if (MAN) return MAN;
    let man; try { const r = await fetch(BASE + 'manifest.json'); if (!r.ok) throw new Error(String(r.status)); man = await r.json(); } catch (e) { throw fontErr(); }
    for (const [fam, f] of Object.entries(man)) { const m = new Map(); cpMap.set(fam, m);
      f.subsets.forEach((s, i) => { for (const part of s.range.split(',')) { const r = part.trim().replace(/^U\+/i, '').split('-'); const a = parseInt(r[0], 16), b = parseInt(r[1] || r[0], 16); if (!Number.isFinite(a)) continue; for (let c = a; c <= b; c++) if (!m.has(c)) m.set(c, i); } }); }
    MAN = man; return MAN;
  }
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  function fileB64(fam, w, i) {
    const f = MAN[fam]; const key = f.key + '/' + f.subsets[i].id + '-' + w;
    if (!files.has(key)) { const p = fetch(BASE + key + '.woff2').then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); }).then(b64).catch(() => { files.delete(key); throw fontErr(); }); files.set(key, p); }
    return files.get(key);
  }
  /* CSS と同じ決め方で、指定の太さに一番近い「持っている太さ」を選ぶ */
  function matchWeight(ws, w) {
    if (ws.indexOf(w) >= 0) return w;
    const up = ws.filter(x => x > w), down = ws.filter(x => x < w).reverse();
    if (w >= 400 && w <= 500) { const mid = up.filter(x => x <= 500); return mid.length ? mid[0] : down.length ? down[0] : up[0]; }
    if (w < 400) return down.length ? down[0] : up[0];
    return up.length ? up[0] : down[0];
  }
  /* 描画用の要素をたどって、必要な「書体|太さ → 部分の番号」を集める */
  function fontNeed(root) {
    const need = new Map(); const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
    while ((n = tw.nextNode())) { const t = n.nodeValue; if (!t || !t.trim()) continue; const cs = getComputedStyle(n.parentElement); const w = parseInt(cs.fontWeight, 10) || 400;
      const fams = cs.fontFamily.split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(x => MAN[x]);
      for (const ch of t) { const cp = ch.codePointAt(0); for (const fam of fams) { const i = cpMap.get(fam).get(cp); if (i == null) continue; const key = fam + '|' + matchWeight(MAN[fam].weights, w); if (!need.has(key)) need.set(key, new Set()); need.get(key).add(i); break; } } }
    return need;
  }
  async function fontsFor(need) {
    const rules = [], waits = [];
    for (const [key, subs] of need) { const [fam, ws] = key.split('|'); const w = Number(ws); const f = MAN[fam];
      for (const i of subs) { const s = f.subsets[i]; const data = await fileB64(fam, w, i); const src = `url(data:font/woff2;base64,${data}) format('woff2')`;
        rules.push(`@font-face{font-family:'${fam}';font-style:normal;font-weight:${w};src:${src};unicode-range:${s.range}}`);
        const fk = key + '|' + i; if (!faces.has(fk)) { const face = new FontFace(fam, src, { weight: String(w), style: 'normal', unicodeRange: s.range }); document.fonts.add(face); faces.set(fk, face.load().catch(() => { faces.delete(fk); throw fontErr(); })); }
        waits.push(faces.get(fk)); } }
    await Promise.all(waits);
    return rules.join('');
  }

  /* ---------- 写真・ロゴ: URL を data: に直す（SVG の中からは外のファイルを読めない） ---------- */
  const dataCache = new Map();
  const blobToData = (b) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); });
  function toDataUrl(src) {
    if (!src || /^data:/.test(src)) return Promise.resolve(src);
    if (!dataCache.has(src)) {
      const viaFetch = () => fetch(src).then(r => { if (!r.ok) throw new Error('image ' + src); return r.blob(); }).then(blobToData);
      const viaImg = () => new Promise((res, rej) => { const im = new Image(); im.onload = () => { try { const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight; cv.getContext('2d').drawImage(im, 0, 0); res(cv.toDataURL('image/png')); } catch (e) { rej(e); } }; im.onerror = () => rej(new Error('image ' + src)); im.src = src; });
      const p = viaFetch().catch(viaImg); p.catch(() => dataCache.delete(src)); dataCache.set(src, p);
    }
    return dataCache.get(src);
  }

  /* ---------- 描画 ---------- */
  function stage() { let el = document.getElementById('imggen-stage'); if (!el) { el = document.createElement('div'); el.id = 'imggen-stage'; el.setAttribute('aria-hidden', 'true'); el.style.cssText = `position:fixed;left:-100000px;top:0;width:${S}px;height:${S}px;overflow:hidden;contain:strict;pointer-events:none`; document.body.appendChild(el); } return el; }
  const BASECSS = '*{box-sizing:border-box}';
  /* はみ出す文字を縮める。戻り値は、縮めても収まらなかった箇所の一覧 */
  function fitAll(root) {
    const over = [];
    root.querySelectorAll('[data-fit]').forEach(el => { const min = parseFloat(el.getAttribute('data-fit')) || 0.6; const base = parseFloat(getComputedStyle(el).fontSize); const par = el.parentElement;
      const room = () => { const pr = par.getBoundingClientRect(); const cs = getComputedStyle(par); let w = pr.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); if (/flex/.test(cs.display) && !/column/.test(cs.flexDirection)) { const gap = parseFloat(cs.columnGap) || 0; for (const sib of par.children) if (sib !== el) w -= sib.getBoundingClientRect().width + gap; } return w; };
      let k = 1; const w0 = el.scrollWidth, r0 = room();
      if (w0 > r0 + 0.5) { k = Math.max(min, r0 / w0); el.style.fontSize = (base * k).toFixed(2) + 'px'; if (el.scrollWidth > room() + 1.5 && k > min) { k = Math.max(min, k * 0.985); el.style.fontSize = (base * k).toFixed(2) + 'px'; } if (el.scrollWidth > room() + 1.5) over.push(el.textContent.slice(0, 40)); } });
    root.querySelectorAll('[data-fitv]').forEach(el => { const min = parseFloat(el.getAttribute('data-fitv')) || 0.5; const base = parseFloat(getComputedStyle(el).fontSize); const span = document.createRange(); span.selectNodeContents(el); const h = span.getBoundingClientRect().height; const room = el.getBoundingClientRect().height * 0.96; if (h > room) el.style.fontSize = (base * Math.max(min, room / h)).toFixed(1) + 'px'; });
    return over;
  }
  /* 枠からはみ出している文字のかたまりを探す（縦方向のあふれ） */
  function overflowY(root) { const out = []; const br = root.firstElementChild.getBoundingClientRect(); root.querySelectorAll('p,h2,span,div').forEach(el => { if (!el.children.length && el.textContent.trim() && !el.hasAttribute('data-fitv')) { const r = el.getBoundingClientRect(); if (r.bottom > br.bottom + 1 || r.right > br.right + 1) out.push(el.textContent.slice(0, 30)); } }); return out; }

  /* 同じ名前（data-hit）を付けた2つのかたまりが上下に重なっていないか */
  function hits(root) { const out = [], by = new Map(); root.querySelectorAll('[data-hit]').forEach(el => { const k = el.getAttribute('data-hit'); if (!by.has(k)) by.set(k, []); by.get(k).push(el.getBoundingClientRect()); });
    for (const [k, rs] of by) for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j]; if (!a.height || !b.height) continue; if (a.left < b.right && b.left < a.right && a.top < b.bottom - 2 && b.top < a.bottom - 2) out.push(k + 'が重なっています'); }
    return out; }

  async function render(kind, data, opt) {
    opt = opt || {}; await loadFonts();
    const d = Object.assign({}, data); for (const k of ['product', 'logo', 'logoDark', 'photo']) if (d[k]) d[k] = await toDataUrl(d[k]);
    const st = stage(); st.innerHTML = TPL[kind](d);
    const fontCss = await fontsFor(fontNeed(st));
    await Promise.all([...st.querySelectorAll('img')].map(im => im.decode().catch(() => null)));
    const over = fitAll(st).map(t => '収まらない文字: ' + t).concat(overflowY(st).map(t => '枠からはみ出す: ' + t), hits(st));
    const css = BASECSS + fontCss;
    const xhtml = new XMLSerializer().serializeToString(st.firstElementChild);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}"><foreignObject x="0" y="0" width="${S}" height="${S}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${S}px;height:${S}px"><style>${css}</style>${xhtml}</div></foreignObject></svg>`;
    st.innerHTML = '';
    const im = new Image(); im.decoding = 'sync';
    await new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(new Error('SVGを画像にできませんでした')); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
    await new Promise(r => setTimeout(r, opt.settle == null ? 60 : opt.settle));     // 埋め込みフォントの読み込み待ち
    const cv = opt.canvas || document.createElement('canvas'); cv.width = S; cv.height = S; const ctx = cv.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, S, S); ctx.drawImage(im, 0, 0, S, S);
    return { canvas: cv, over, svgBytes: svg.length };
  }
  const toBlob = (cv, type, q) => new Promise((res, rej) => { try { cv.toBlob(b => b ? res(b) : rej(new Error('画像の書き出しに失敗しました')), type || 'image/jpeg', q == null ? 0.92 : q); } catch (e) { rej(e); } });

  return { S, TPL, render, toBlob, loadFonts, toDataUrl, esc };
})();

type ImgApi = {
  render(kind: string, data: Record<string, unknown>, opt?: { canvas?: HTMLCanvasElement; settle?: number }): Promise<{ canvas: HTMLCanvasElement; over: string[]; svgBytes: number }>;
  toBlob(cv: HTMLCanvasElement, type?: string, q?: number): Promise<Blob>;
};
export const IMG = IMG_IMPL as unknown as ImgApi;
