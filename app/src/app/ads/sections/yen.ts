export const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);
