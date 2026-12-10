import { requireFinance } from "@/lib/auth/session";
import { saleCsv, saleDocNo } from "@/lib/company-calc";
import { getPartSaleDocument } from "@/lib/part-sales";

// 取引先の ZERO-BIT に入れる CSV（部品1個＝1行）。確定した販売だけ。
export async function GET(_req: Request, ctx: RouteContext<"/finance/part-sales/[id]/csv">) {
  const { id } = await ctx.params;
  await requireFinance(`/finance/part-sales/${encodeURIComponent(id)}`);
  const sale = /^\d{1,15}$/.test(id) ? await getPartSaleDocument(Number(id)) : null;
  if (!sale) return new Response("その販売はないか、まだ確定していません。", { status: 404 });
  const docNo = saleDocNo(sale.id);
  return new Response(saleCsv(docNo, sale.soldOn, sale.items), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${docNo}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
