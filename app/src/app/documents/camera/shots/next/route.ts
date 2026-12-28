import { nextShot } from "@/lib/doc-camera";
import { cameraUserId, denied, noStore } from "../../access";

// スマホが、撮る合図があるかを聞きに来る窓口（開いていることの記録も兼ねるので POST）
export async function POST() {
  const userId = await cameraUserId();
  if (userId === null) return denied();
  return Response.json({ id: await nextShot(userId) }, { headers: noStore });
}
