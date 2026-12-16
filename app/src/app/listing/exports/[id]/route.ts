import { canManage, getViewer } from "@/lib/auth/session";
import { exportFile } from "@/lib/listing/export";

// 書き出した在庫ファイル（Excel）を取り出す（代表・管理者だけ）
export async function GET(_req: Request, ctx: RouteContext<"/listing/exports/[id]">) {
  const viewer = await getViewer();
  if (!viewer || !canManage(viewer)) return new Response("権限がありません", { status: 403 });
  const { id } = await ctx.params;
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return new Response("見つかりません", { status: 404 });
  const f = await exportFile(n);
  if (!f) return new Response("見つかりません", { status: 404 });
  return new Response(new Uint8Array(f.bytes), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
