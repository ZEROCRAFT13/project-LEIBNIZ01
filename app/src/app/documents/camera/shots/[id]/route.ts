import { discardShot, failShot, getShot, putShot } from "@/lib/doc-camera";
import { MAX_DOCUMENT_BYTES } from "@/lib/document-calc";
import { cameraUserId, denied, isShotId, noStore } from "../../access";

type Context = RouteContext<"/documents/camera/shots/[id]">;

const gone = () => Response.json({ error: "この合図はもう使えません。もう一度撮ってください。" }, { status: 404, headers: noStore });

/** PC が写真を受け取る。まだ撮れていなければ 202 */
export async function GET(_request: Request, ctx: Context) {
  const { id } = await ctx.params;
  const userId = await cameraUserId();
  if (userId === null) return denied();
  const shot = isShotId(id) ? await getShot(userId, id) : null;
  if (!shot) return gone();
  if (shot.error) return Response.json({ error: shot.error }, { status: 422, headers: noStore });
  if (!shot.photo || !shot.mimeType) return new Response(null, { status: 202, headers: noStore });
  return new Response(new Uint8Array(shot.photo), {
    headers: { ...noStore, "Content-Type": shot.mimeType, "X-Content-Type-Options": "nosniff" },
  });
}

/** スマホが写真を置く。本文が空なら、撮れなかったという知らせ */
export async function PUT(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  const userId = await cameraUserId();
  if (userId === null) return denied();
  if (!isShotId(id)) return gone();
  if (Number(request.headers.get("content-length")) > MAX_DOCUMENT_BYTES) return new Response(null, { status: 413, headers: noStore });
  const bytes = new Uint8Array(await request.arrayBuffer());
  const ok = bytes.byteLength === 0 ? await failShot(userId, id) : await putShot(userId, id, bytes);
  return ok ? new Response(null, { status: 204, headers: noStore }) : gone();
}

/** PC が受け取り終わったら消す */
export async function DELETE(_request: Request, ctx: Context) {
  const { id } = await ctx.params;
  const userId = await cameraUserId();
  if (userId === null) return denied();
  if (isShotId(id)) await discardShot(userId, id);
  return new Response(null, { status: 204, headers: noStore });
}
