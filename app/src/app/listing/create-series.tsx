"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createSeriesAction } from "./edit-actions";

/** 新しいシリーズを作る（作ったら「シリーズの設定」へ） */
export function CreateSeriesForm() {
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createSeriesAction(name);
          if (r.ok && r.id) router.push(`/listing/series/${r.id}/settings`);
          else setMsg(r.message);
        });
      }}
      className="flex flex-wrap items-center gap-2 px-5 pt-4"
    >
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="新しいシリーズの名前" aria-label="新しいシリーズの名前" className="w-72 rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm" />
      <button type="submit" disabled={pending || !name.trim()} className="inline-flex min-h-9 items-center rounded-md border border-[#1f4fd1] bg-[#1f4fd1] px-3.5 text-sm font-medium text-white disabled:opacity-50">
        シリーズを作る
      </button>
      {msg && <span role="alert" className="text-sm text-[#8a1c12]">{msg}</span>}
    </form>
  );
}
