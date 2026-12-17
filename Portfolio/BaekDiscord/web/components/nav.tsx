"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/", label: "소개" },
  { href: "/control", label: "관제" },
  { href: "/pricing", label: "요금제" },
  { href: "/products", label: "프로덕트" },
  { href: "/console", label: "CLI 콘솔" },
];
// Used less: behind "더 보기" so the bar stays short as features grow.
const more = [
  { href: "/compile", label: "컴파일러" },
  // Kept until 2026-12-31 (design gate UC2); archived then unless M0 opens.
  { href: "/teams", label: "팀 다이제스트" },
];

export function Nav() {
  const pathname = usePathname();
  // An invited friend's page: the other pages are not open to them.
  if (pathname === "/together")
    return (
      <header className="flex h-12 items-center border-b border-border bg-surface px-4">
        <span className="mx-auto w-full max-w-4xl font-semibold tracking-tight">DevHub 우리 방</span>
      </header>
    );
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex h-12 w-full max-w-7xl items-center gap-3 px-4 sm:gap-6">
        <Link href="/" className="shrink-0 font-semibold tracking-tight text-foreground">
          DevHub
        </Link>
        <nav className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap text-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {links.map((l) => {
            const active = l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                className={`rounded-md px-2.5 py-1 transition ${active ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
              >
                {l.label}
              </Link>
            );
          })}
          <details key={pathname} className="relative">
            <summary
              className={`cursor-pointer list-none rounded-md px-2.5 py-1 transition [&::-webkit-details-marker]:hidden ${more.some((l) => pathname.startsWith(l.href)) ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}
            >
              더 보기
            </summary>
            <div className="fixed z-50 mt-1 min-w-36 rounded-md border border-border bg-surface p-1 shadow-lg">
              {more.map((l) => (
                <Link key={l.href} href={l.href} className={`block rounded px-2.5 py-1.5 ${pathname.startsWith(l.href) ? "bg-surface-2 text-foreground" : "text-muted hover:text-foreground"}`}>
                  {l.label}
                </Link>
              ))}
            </div>
          </details>
        </nav>
        <div className="ml-auto hidden shrink-0 text-xs text-muted sm:block">v0.4 · 로컬 러너</div>
      </div>
    </header>
  );
}
