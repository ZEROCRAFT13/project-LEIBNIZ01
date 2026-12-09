import Link from "next/link";
import { localHealth } from "@/lib/ai/gateway";
import { ymdHm } from "@/lib/format";

/**
 * ローカルLLMが止まっているときの知らせ（ホーム。代表・管理する人だけ）。
 * 仕事が10分以上待っているのに、worker が10分以上取りに来ていなければ出す（停電のあとのパスフレーズ待ちなど）。
 * worker が来ていても、モデルが GPU に全部載っていなければ（一部が CPU で動いて遅い）知らせる
 */
export async function LocalLlmAlert() {
  const h = await localHealth();
  if (!h.stale && h.offGpu.length === 0) return null;
  if (!h.stale) {
    return (
      <p role="alert" className="rounded-md border-2 border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <span className="font-bold">事務所のローカルLLMが GPU で動いていません</span>
        （{h.offGpu.map((w) => `${w.name}：GPU に ${Math.round(w.share * 100)}%`).join("、")}）。CPU で動くので、とても遅くなります。
        サーバーで <code className="font-mono">sudo systemctl restart ollama</code> を打ち、<code className="font-mono">ollama ps</code> が「100% GPU」になるか確かめてください。
        <Link href="/settings/ai" className="ml-1 font-bold underline">
          ローカルLLMの設定
        </Link>
      </p>
    );
  }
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
