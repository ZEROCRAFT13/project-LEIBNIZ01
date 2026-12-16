import { canManage, getViewer } from "@/lib/auth/session";
import { readListingFile } from "@/lib/listing/files";

// 出品台帳の素材（写真・ロゴ）と商品画像を、ログインした代表・管理者に返す（画像を作る画面が読む。同じ場所から読むので、描くときに困らない）
export async function GET(_req: Request, ctx: RouteContext<"/listing/files/[name]">) {
  const viewer = await getViewer();
  if (!viewer || !canManage(viewer)) return new Response("権限がありません", { status: 403 });
  const { name } = await ctx.params;
  const f = await readListingFile(decodeURIComponent(name));
  if (!f) return new Response("見つかりません", { status: 404 });
  return new Response(new Uint8Array(f.bytes), {
    headers: { "Content-Type": f.type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
