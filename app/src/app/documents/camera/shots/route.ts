import { requestShot } from "@/lib/doc-camera";
import { cameraUserId, denied, noStore } from "../access";

// PC が、スマホに撮る合図を出す窓口
export async function POST() {
  const userId = await cameraUserId();
  if (userId === null) return denied();
  const id = await requestShot(userId);
  if (!id) return Response.json({ error: "スマホの撮影用のページが開いていません。" }, { status: 409, headers: noStore });
  return Response.json({ id }, { status: 201, headers: noStore });
}
