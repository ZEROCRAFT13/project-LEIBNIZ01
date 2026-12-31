import type { PickListing } from "@/lib/amazon-ads/listing-picks-calc";
import { ROLE_LABEL } from "@/lib/amazon-ads/policy-calc";

/** 選んだ機種の役割を「主力」にするか。変わる機種と、変えない機種の数を、保存の前に見せる */
export function MainRoleField({ listings, checked, onChange }: { listings: PickListing[]; checked: boolean; onChange: (v: boolean) => void }) {
  // 同じ機種の FBA と自社出荷は1つに数える
  const roles = [...new Map(listings.map((l) => [l.skuCode, l.role])).values()];
  const normal = roles.filter((r) => r === "normal").length;
  const kept = (["spec_only", "none"] as const).map((k) => ({ label: ROLE_LABEL[k], n: roles.filter((r) => r === k).length })).filter((x) => x.n > 0);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <label className="flex items-center gap-2 font-bold">
        <input type="checkbox" name="markMain" value="1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        選んだ機種の役割を「主力」にする
      </label>
      <span className="text-xs leading-5 text-stone-600">
        キャンペーン名に「主力」と入れると、自動でチェックが入ります。下書きができたときに変わり、下書きを破棄しても戻りません。
      </span>
      {checked && roles.length > 0 && (
        <span role="status" className="text-xs leading-5">
          {normal > 0 ? `${normal}機種を「主力」にします。` : "新しく「主力」にする機種はありません。"}
          {kept.map((x) => `「${x.label}」の${x.n}機種は変えません。`).join("")}
        </span>
      )}
    </div>
  );
}
