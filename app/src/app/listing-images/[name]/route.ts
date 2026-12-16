import { readListingFile } from "@/lib/listing/files";

// 商品画像（出品台帳で作った・上げた画像）。Amazon が読みに来るので、ログインなしで見られる。
// 商品画像だけを返す（素材の写真・ロゴや、ほかのファイルは返さない）。名前に内容の要約が入るので、長くキャッシュしてよい
export async function GET(_req: Request, ctx: RouteContext<"/listing-images/[name]">) {
  const { name } = await ctx.params;
  const f = await readListingFile(decodeURIComponent(name), "product");
  if (!f) return new Response("見つかりません", { status: 404 });
  return new Response(new Uint8Array(f.bytes), {
    headers: { "Content-Type": f.type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
