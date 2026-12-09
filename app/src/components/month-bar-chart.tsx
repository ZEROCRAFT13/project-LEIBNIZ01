import Link from "next/link";

// 月ごとの棒グラフ（1系列。サーバーで SVG を作る）。
//   ・0 の線から上下に伸ばす（赤字の月は下に）。棒は細く（24px まで）、先だけ角を丸める
//   ・bars は古い月から順に並べる。値の文字は最新の月だけ（ほかは、棒に重ねると出る説明と、下の表で見る）
//   ・棒はその月へのリンク（キーボードでも選べる）

export type MonthBar = { month: string; label: string; value: number | null; href: string; title: string };

const W = 720;
const H = 220;
const PAD = { top: 20, right: 12, bottom: 28, left: 64 };
const BAR = 24;
const BLUE = "#257de0";
const GRID = "#e7e7e7";
const BASE = "#c2c2c2";
const INK2 = "#666666";

/** 目盛りの間隔（1・2・5 × 10のべき） */
function niceStep(range: number, count: number): number {
  const raw = range / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** 目盛りの文字（万円単位） */
function tickLabel(v: number): string {
  if (v === 0) return "0";
  const man = v / 10_000;
  return `${Number.isInteger(man) ? man.toLocaleString("ja-JP") : man.toFixed(1)}万`;
}

/** 棒の形（先だけ半径4で丸める。0 側は角のまま） */
function barPath(x: number, y0: number, y1: number, w: number): string {
  const h = Math.abs(y1 - y0);
  const r = Math.min(4, h, w / 2);
  if (y1 < y0) {
    // 上に伸びる
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 + r} V${y0} Z`;
  }
  return `M${x},${y0} V${y1 - r} Q${x},${y1} ${x + r},${y1} H${x + w - r} Q${x + w},${y1} ${x + w},${y1 - r} V${y0} Z`;
}

export function MonthBarChart({ bars, caption, latestLabel }: { bars: MonthBar[]; caption: string; latestLabel: string | null }) {
  const values = bars.flatMap((b) => (b.value === null ? [] : [b.value]));
  if (values.length === 0) return null;
  let max = Math.max(0, ...values);
  let min = Math.min(0, ...values);
  if (max === min) max = 10_000;
  const step = niceStep(max - min, 4);
  max = Math.ceil(max / step) * step;
  min = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(v);

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + ((max - v) / (max - min)) * plotH;
  const band = plotW / bars.length;
  const zeroY = y(0);
  // 値の文字を付ける、いちばん新しい月（bars は古い順）
  let last = -1;
  bars.forEach((b, i) => {
    if (b.value !== null) last = i;
  });

  return (
    <figure className="flex flex-col gap-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={caption}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? BASE : GRID} strokeWidth={1} />
            <text x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill={INK2}>
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const cx = PAD.left + band * i + band / 2;
          return (
            <g key={b.month}>
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill={INK2}>
                {b.label}
              </text>
              {b.value !== null && (
                <Link href={b.href} aria-label={b.title}>
                  <title>{b.title}</title>
                  {/* 押しやすいよう、棒より広い透明の範囲 */}
                  <rect x={cx - band / 2} y={PAD.top} width={band} height={plotH} fill="transparent" />
                  {b.value !== 0 && <path d={barPath(cx - BAR / 2, zeroY, y(b.value), BAR)} fill={BLUE} />}
                  {i === last && latestLabel && (
                    <text
                      x={cx}
                      y={b.value >= 0 ? y(b.value) - 6 : y(b.value) + 14}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={700}
                      fill="#1c1917"
                    >
                      {latestLabel}
                    </text>
                  )}
                </Link>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="text-xs text-stone-500">{caption}</figcaption>
    </figure>
  );
}
