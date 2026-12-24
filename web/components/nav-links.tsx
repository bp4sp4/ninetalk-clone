"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { openFromMenu } from "@/lib/pick";

const LINKS = [
  { href: "/students", label: "학생 카톡", icon: "M4 5h16v11H9l-5 4z" },
  { href: "/groups", label: "가망·그룹", icon: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 20c0-3.5 3-5 6.5-5s6.5 1.5 6.5 5M16 4.5a3.5 3.5 0 0 1 0 6.5M18.5 15.5c2 .7 3 2.2 3 4.5" },
  { href: "/auto", label: "자동발송", icon: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18" },
  { href: "/jobs", label: "발송 내역", icon: "M5 4h14v16H5zM9 9h6M9 13h6" },
  { href: "/friends", label: "카톡 친구", icon: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21c0-4 3.6-6 8-6s8 2 8 6" },
  { href: "/office", label: "오피스", icon: "M4 21V5l8-2v18M12 8h8v13M2 21h20M7.5 8.5h1M7.5 12.5h1M7.5 16.5h1M15.5 12.5h1M15.5 16.5h1" },
] as const;

/** What the pages are called, also those not in the menu. */
export const PAGE_NAMES: Record<string, string> = {
  ...Object.fromEntries(LINKS.map(({ href, label }) => [href, label])),
  "/friends?add": "새 친구 추가",
  "/friends/import": "카톡 친구 불러오기",
  "/compose": "메시지 작성",
  "/dashboard": "홈",
};

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto md:flex-col">
      {LINKS.map((link) => {
        const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
        return (
          <Link
            key={link.href}
            href={link.href}
            onClick={() => openFromMenu(link.href)}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-12 shrink-0 items-center gap-3 rounded-2xl px-3.5 text-[15px] transition ${
              active ? "bg-accent-soft font-bold text-accent" : "font-medium text-body hover:bg-fill"
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d={link.icon} />
            </svg>
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
