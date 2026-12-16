// ヒーロー画像用：写真の白い背景を透明にし、余白を切り詰める（台帳の Cut.url をそのまま移したもの。画面で動く）
//   周りから続いている白だけを抜く。ケースの中の白い部分は、外とつながっていなければ残る。もともと背景が透明な写真は、余白の切り詰めだけ
/* eslint-disable */
// @ts-nocheck
import { IMG } from "./imggen";
const Cut: any = { cache: new Map() };
Cut.url = async (src) => {
  if (!src) return src;
  if (Cut.cache.has(src)) return Cut.cache.get(src);
  const p = (async () => {
    const im = new Image(); im.decoding = 'async';
    await new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(new Error('写真を読み込めません')); im.src = src; });
    const k = Math.min(1, 1800 / Math.max(im.naturalWidth, im.naturalHeight)); const W = Math.max(1, Math.round(im.naturalWidth * k)), H = Math.max(1, Math.round(im.naturalHeight * k));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0, W, H);
    const id = g.getImageData(0, 0, W, H), px = id.data, N = W * H;
    const corners = [0, W - 1, (H - 1) * W, N - 1].filter(i => px[i * 4 + 3] < 250).length;
    if (corners < 3) {                                                  // 背景が透明でない → 外から続く白を抜く
      const white = (i) => { const r = px[i * 4], gg = px[i * 4 + 1], b = px[i * 4 + 2]; const mn = Math.min(r, gg, b), mx = Math.max(r, gg, b); return mn >= 232 && mx - mn <= 20; };
      const bg = new Uint8Array(N), q = new Int32Array(N); let qh = 0, qt = 0;
      const push = (i) => { if (!bg[i] && white(i)) { bg[i] = 1; q[qt++] = i; } };
      for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); } for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
      while (qh < qt) { const i = q[qh++], x = i % W; if (x > 0) push(i - 1); if (x < W - 1) push(i + 1); if (i >= W) push(i - W); if (i < N - W) push(i + W); }
      for (let i = 0; i < N; i++) if (bg[i]) px[i * 4 + 3] = 0;
      for (let i = 0; i < N; i++) { if (bg[i]) continue; const x = i % W;              // 縁: 背景に接する明るい画素は、明るさに応じて薄くする（白いにじみを消す）
        if (!((x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (i >= W && bg[i - W]) || (i < N - W && bg[i + W]))) continue;
        const mn = Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]); if (mn > 190) px[i * 4 + 3] = Math.round(px[i * 4 + 3] * Math.max(0, Math.min(1, (255 - mn) / 65))); }
      g.putImageData(id, 0, 0);
    }
    let x0 = W, y0 = H, x1 = -1, y1 = -1;                               // 余白を切り詰める
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return src;                                             // 全部抜けてしまった → 元のまま
    const m = 2; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(W - 1, x1 + m); y1 = Math.min(H - 1, y1 + m);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1; out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    const blob = await IMG.toBlob(out, 'image/png'); return URL.createObjectURL(blob);
  })();
  Cut.cache.set(src, p); p.catch(() => Cut.cache.delete(src));
  return p;
};

export const cutUrl = (src: string): Promise<string> => Cut.url(src);
