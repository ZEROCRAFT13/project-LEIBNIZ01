import Link from "next/link";
import { localHealth } from "@/lib/ai/gateway";
import { ymdHm } from "@/lib/format";

/**
 * ローカルLLMが止まっているときの知らせ（ホーム。代表・管理する人だけ）。
 * 仕事が10分以上待っているのに、worker が10分以上取りに来ていなければ出す（停電のあとのパスフレーズ待ちなど）
 */
export async function LocalLlmAlert() {
  const h = await localHealth();
  if (!h.stale) return null;
  return (
    <p role="alert" className="rounded-md border-2 border-red-600 bg-red-50 px-4 py-3 text-sm text-red-900">
      <span className="font-bold">事務所のローカルLLMが止まっているようです</span>
      （最後に来たのは {h.lastSeenAt ? ymdHm(h.lastSeenAt) : "まだ一度もありません"}。待っている仕事 {h.waiting}件）。
      停電のあとなら、サーバーのモニターとキーボードでディスクのパスフレーズを入れてください。
      <Link href="/settings/ai" className="ml-1 font-bold underline">
        ローカルLLMの設定
      </Link>
    </p>
  );
}
