"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import {
  createInternalAsset,
  disposeInternalPart,
  issueInternalPart,
  moveInternalPart,
  retireInternalAsset,
  returnInternalPart,
  reviewInternalPart,
  setInternalPartCondition,
} from "@/lib/internal-parts";

// 自社用の部品と機器の操作。最初に requireManager で「代表・管理者がログインしているか」を確かめる。

export type InternalState = { ok: boolean; message: string; at: number } | null;

export async function internalAction(_prev: InternalState, formData: FormData): Promise<InternalState> {
  const viewer = await requireManager("/internal");
  const uid = viewer.user.id;
  const id = Number(formData.get("id"));
  const op = formData.get("op");
  const r =
    op === "issue"
      ? await issueInternalPart(
          uid,
          {
            code: formData.get("code"),
            purpose: formData.get("purpose"),
            assetId: formData.get("assetId"),
            location: formData.get("location"),
            categoryId: formData.get("categoryId"),
            issuedOn: formData.get("issuedOn"),
          },
          todayJst(),
        )
      : op === "asset"
        ? await createInternalAsset(uid, { name: formData.get("name"), purpose: formData.get("purpose"), location: formData.get("location") })
        : op === "retire"
          ? await retireInternalAsset(uid, id)
          : op === "move"
            ? await moveInternalPart(uid, id, { assetId: formData.get("assetId"), location: formData.get("location") })
            : op === "broken" || op === "ok"
              ? await setInternalPartCondition(uid, id, op)
              : op === "dispose"
                ? await disposeInternalPart(uid, id, { kind: formData.get("kind"), reason: formData.get("reason"), disposedOn: formData.get("disposedOn") }, todayJst())
                : op === "return"
                  ? await returnInternalPart(uid, id)
                  : op === "review"
                    ? await reviewInternalPart(uid, id)
                    : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
