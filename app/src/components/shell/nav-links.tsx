"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

export type NavItem = { href: string; label: string; badge?: number; urgent?: boolean };
export type NavGroup = NavItem[];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 左のメニュー（スマホでは上の帯の「メニュー」から開く）。今いる画面を白く出す */
export function NavLinks({ groups, children }: { groups: NavGroup[]; children?: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const current = groups.flat().find((i) => isActive(pathname, i.href));
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="main-menu"
        className="ml-auto flex min-h-10 items-center gap-2 rounded-md border border-stone-700 px-3 text-sm text-stone-200 md:hidden"
      >
        {current?.label ?? "メニュー"}
        <span aria-hidden="true">{open ? "▲" : "▼"}</span>
      </button>
      <div id="main-menu" className={`${open ? "flex" : "hidden"} w-full flex-col gap-3 md:flex md:flex-1`}>
        {groups.map((g, i) => (
          <ul key={i} className="flex flex-col gap-0.5 border-stone-800 pt-3 first:pt-0 [&:not(:first-child)]:border-t">
            {g.map((item) => {
              const on = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setOpen(false)}
                    aria-current={on ? "page" : undefined}
                    className={`flex min-h-10 items-center justify-between gap-2 rounded-md px-3 text-sm ${
                      on ? "bg-white font-medium text-stone-900" : "text-[#c9ccd3] hover:bg-stone-800 hover:text-white"
                    }`}
                  >
                    {item.label}
                    {item.badge !== undefined && item.badge > 0 && (
                      <span
                        className={`rounded-full px-2 text-xs font-bold ${item.urgent ? "bg-[#fbe1de] text-[#8a1c12]" : "bg-[#fdebd9] text-[#7a2e05]"}`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}
        {children}
      </div>
    </>
  );
}
