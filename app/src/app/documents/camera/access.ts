import "server-only";
import { canDocuments, getViewer } from "@/lib/auth/session";

/** 書類を扱える人の id。画面の中から fetch で呼ぶ窓口なので、ログイン画面へ回さず、null（呼ぶ側で 401）にする */
export async function cameraUserId(): Promise<number | null> {
  const viewer = await getViewer();
  return viewer && canDocuments(viewer) ? viewer.user.id : null;
}

export const noStore = { "Cache-Control": "no-store" };
export const denied = () => Response.json({ error: "ログインし直してください。" }, { status: 401, headers: noStore });
export const isShotId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
