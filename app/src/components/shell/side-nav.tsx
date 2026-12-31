import Link from "next/link";
import { logoutAction } from "@/app/login/actions";
import { NavLinks, type NavGroup } from "@/components/shell/nav-links";
import { canAds, canAssemble, canDocuments, canFinance, canInbox, canInspect, canManage, canPurchase, getViewer } from "@/lib/auth/session";
import { countOpenProposals } from "@/lib/amazon-ads/proposals";
import { inboxCounts } from "@/lib/pii/inbox";
import { countOpenRequests } from "@/lib/registration-requests";
import { countOpenRepairs } from "@/lib/repairs";
import { countOpenTasks } from "@/lib/tasks";
import { brandName } from "@/lib/brand";

// 左のメニュー（デザインの黒い帯）。ログインしている人と役割に合わせて出し分ける（見せ分けだけ。守りは各画面の require〜）。
// スマホ・タブレットの幅では上の帯になり、「メニュー」から開く。ログインしていなければ何も出さない。
export async function SideNav() {
  const viewer = await getViewer();
  if (!viewer) return null;

  const tasks = viewer.kind === "worker" ? null : await countOpenTasks(viewer.roles);
  const inbox = canInbox(viewer) ? await inboxCounts() : null;
  const requests = inbox ? await countOpenRequests() : 0;
  const repairs = inbox ? await countOpenRepairs() : 0;
  const inboxOpen = inbox ? Object.values(inbox.needsReply).reduce((a, b) => a + b, 0) : 0;
  const adProposals = canAds(viewer) ? await countOpenProposals() : null;
  const groups: NavGroup[] =
    viewer.kind === "worker"
      ? [[{ href: "/assembly", label: "組立・梱包" }, ...(canInspect(viewer) ? [{ href: "/inspection", label: "検品" }] : [])]]
      : [
          [
            { href: "/", label: "ホーム" },
            ...(inbox ? [{ href: "/inbox", label: "受信箱", badge: inboxOpen, urgent: inbox.overdue > 0 }, { href: "/registrations", label: "製品登録", badge: requests }, { href: "/repairs", label: "修理", badge: repairs }] : []),
            { href: "/todo", label: "ToDo", badge: tasks?.open, urgent: (tasks?.overdue ?? 0) > 0 },
            { href: "/trace", label: "個体トレース" },
          ],
          [
            ...(canPurchase(viewer) ? [{ href: "/purchases", label: "仕入れ・入荷" }] : []),
            ...(canDocuments(viewer) ? [{ href: "/documents", label: "書類" }] : []),
          ],
          [
            ...(canAssemble(viewer) ? [{ href: "/assembly", label: "組立・梱包" }, { href: "/labels", label: "管理番号シール" }] : []),
            ...(canInspect(viewer) ? [{ href: "/inspection", label: "検品" }] : []),
          ],
          [
            ...(canManage(viewer) ? [{ href: "/listing", label: "出品台帳" }, { href: "/fba", label: "FBA 納品" }, { href: "/fbm", label: "自社出荷" }, { href: "/direct", label: "直販の注文" }, { href: "/internal", label: "自社用の部品" }] : []),
          ],
          [
            ...(canFinance(viewer)
              ? [
                  { href: "/sales", label: "売上・広告" },
                  ...(adProposals !== null ? [{ href: "/ads", label: "広告の運用", badge: adProposals }] : []),
                  { href: "/finance", label: "会計・入金" },
                ]
              : []),
          ],
          [...(canManage(viewer) ? [{ href: "/settings", label: "設定" }] : [])],
        ].filter((g) => g.length > 0);

  return (
    <nav
      aria-label="メインメニュー"
      className="flex flex-wrap items-center gap-x-4 gap-y-3 bg-stone-900 px-4 py-3 text-white md:sticky md:top-0 md:h-screen md:w-58 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:gap-6 md:overflow-y-auto md:px-3.5 md:py-5 print:hidden"
    >
      <Link href={viewer.kind === "worker" ? "/assembly" : "/"} className="flex flex-col gap-0.5 md:px-3 md:py-1">
        <span className="font-mono text-lg font-medium tracking-[0.06em]">{brandName()}</span>
        <span className="hidden text-xs text-[#a3a8b2] md:block">基幹システム</span>
      </Link>
      {process.env.NODE_ENV !== "production" && (
        <span className="hidden rounded bg-amber-200 px-2 py-1 text-xs font-medium text-amber-950 md:mx-3 md:block md:self-start">開発中（ダミーデータ）</span>
      )}
      <NavLinks groups={groups}>
        <form action={logoutAction} className="mt-auto flex flex-col gap-2 border-t border-stone-800 px-3 pt-4 text-xs text-[#a3a8b2]">
          <span>
            {viewer.user.name}
            {viewer.device && <span>（{viewer.device.name}）</span>}
          </span>
          <button type="submit" className="flex min-h-9 items-center justify-center rounded-md border border-stone-700 px-3 text-sm text-stone-200 hover:bg-stone-800">
            {viewer.kind === "worker" ? "作業を終える・交代" : "ログアウト"}
          </button>
        </form>
      </NavLinks>
    </nav>
  );
}
