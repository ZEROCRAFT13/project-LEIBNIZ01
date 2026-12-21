import { Suspense } from "react";
import { ListingTabs } from "./tabs";

// 出品台帳：上にタブ（前の出品台帳と同じ形）。中身の各ページはログインを確かめてから読む
export default function ListingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <Suspense fallback={<div className="h-11 border-b border-stone-300 bg-white" />}>
        <ListingTabs />
      </Suspense>
      {children}
    </div>
  );
}
