"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useClinicName } from "./SettingsProvider";
import { useSession } from "./SessionProvider";
import { canHandleMoney, isAdmin, ROLE_LABEL, type Role } from "@/lib/roles";
import { Icon, Logo, type IconName } from "./Icon";
import { InstallApp } from "./InstallApp";

interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  badge?: "requests" | "lab" | "inventory" | "ortho" | "messages";
  needs?: "money" | "admin" | "frontdesk";
  group: "تشغيل" | "سريري" | "إدارة";
}

const NAV: NavItem[] = [
  { href: "/", label: "لوحة اليوم", icon: "tooth", group: "تشغيل" },
  { href: "/appointments", label: "المواعيد", icon: "calendar", group: "تشغيل" },
  { href: "/patients", label: "المرضى", icon: "user", group: "تشغيل" },
  { href: "/leads", label: "الاستفسارات", icon: "inbox", needs: "frontdesk", group: "تشغيل" },
  { href: "/ortho", label: "متابعة التقويم", icon: "tooth", badge: "ortho", group: "سريري" },
  { href: "/imaging", label: "التصوير والأشعة", icon: "scan", group: "سريري" },
  { href: "/documents", label: "مركز المستندات", icon: "file", group: "سريري" },
  { href: "/lab", label: "المختبر", icon: "flask", badge: "lab", group: "سريري" },
  { href: "/recall", label: "المتابعة والاستدعاء", icon: "phone", group: "سريري" },
  { href: "/requests", label: "طلبات المرضى", icon: "inbox", badge: "requests", group: "سريري" },
  { href: "/finance", label: "المالية", icon: "wallet", needs: "money", group: "إدارة" },
  { href: "/inventory", label: "المخزون", icon: "box", badge: "inventory", group: "إدارة" },
  { href: "/messages", label: "رسائل الفريق", icon: "chat", badge: "messages", group: "إدارة" },
  { href: "/tasks", label: "مهام الفريق", icon: "clipboard", group: "إدارة" },
  { href: "/report", label: "التقارير", icon: "chart", group: "إدارة" },
  { href: "/executive", label: "غرفة القيادة", icon: "chart", needs: "admin", group: "إدارة" },
  { href: "/settings", label: "الإعدادات", icon: "settings", needs: "admin", group: "إدارة" },
];

const BARE_PATHS = ["/login", "/setup", "/display", "/book", "/print"];

const GROUP_ORDER: NavItem["group"][] = ["تشغيل", "سريري", "إدارة"];

function pageTitle(pathname: string): string {
  const item = NAV.find((entry) => entry.href === "/"
    ? pathname === "/"
    : pathname === entry.href || pathname.startsWith(entry.href + "/"));
  return item?.label ?? "AQLAN CENTER";
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const clinicName = useClinicName();
  const session = useSession();
  const nav = NAV.filter((item) =>
    item.needs === "admin" ? isAdmin(session?.role)
      : item.needs === "money" ? canHandleMoney(session?.role)
      : item.needs === "frontdesk" ? session?.role === "admin" || session?.role === "reception"
      : true);

  const [badges, setBadges] = useState<
    { requests: number; lab: number; inventory: number; ortho: number; messages: number }
  >({ requests: 0, lab: 0, inventory: 0, ortho: 0, messages: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const [sidebarCompact, setSidebarCompact] = useState(false);

  const bare = BARE_PATHS.some((path) => pathname === path || pathname.startsWith(path + "/"));
  const title = useMemo(() => pageTitle(pathname), [pathname]);

  const loadBadges = useCallback(async () => {
    try {
      const [requests, lab, inventory, ortho, messages] = await Promise.all([
        fetch("/api/booking-requests?status=new", { cache: "no-store" }),
        fetch("/api/lab?summary=1", { cache: "no-store" }),
        fetch("/api/inventory?summary=1", { cache: "no-store" }),
        fetch("/api/ortho?summary=1", { cache: "no-store" }),
        fetch("/api/messages?unread=1", { cache: "no-store" }),
      ]);
      const next = { requests: 0, lab: 0, inventory: 0, ortho: 0, messages: 0 };
      if (requests.ok) next.requests = ((await requests.json()) as unknown[]).length;
      if (lab.ok) next.lab = Number(((await lab.json()) as { late?: number }).late ?? 0);
      if (inventory.ok) next.inventory = Number(((await inventory.json()) as { attention?: number }).attention ?? 0);
      if (ortho.ok) next.ortho = Number(((await ortho.json()) as { overdue?: number }).overdue ?? 0);
      if (messages.ok) next.messages = Number(((await messages.json()) as { unread?: number }).unread ?? 0);
      setBadges(next);
    } catch {
      // Keep the previous counters if a refresh fails.
    }
  }, []);

  useEffect(() => { setMoreOpen(false); }, [pathname]);

  useEffect(() => {
    if (bare) return;
    void loadBadges();
    const timer = setInterval(() => { void loadBadges(); }, 60_000);
    return () => clearInterval(timer);
  }, [bare, loadBadges]);

  if (bare) return <>{children}</>;

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.location.href = "/login";
  };

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");

  const rest = nav.slice(4);
  const restActive = rest.some((item) => isActive(item.href));
  const restBadges = rest.reduce((sum, item) => sum + (item.badge ? badges[item.badge] : 0), 0);

  return (
    <div className="min-h-full bg-slate-50 lg:flex">
      <aside
        className={`hidden shrink-0 border-l border-slate-800 bg-[#0b1727] text-white transition-all duration-200 lg:flex lg:flex-col ${
          sidebarCompact ? "w-[84px]" : "w-[252px]"
        }`}
      >
        <div className="flex min-h-[76px] items-center gap-3 border-b border-white/10 px-4">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-white/8 text-white">
            <Logo className="h-8 w-8" />
          </div>
          {!sidebarCompact ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-black tracking-tight">{clinicName}</p>
              <p className="mt-0.5 text-[9px] font-semibold tracking-[0.08em] text-white/35">CLINIC OPERATING SYSTEM</p>
            </div>
          ) : null}
          <button
            onClick={() => setSidebarCompact((value) => !value)}
            aria-label={sidebarCompact ? "توسيع القائمة" : "تصغير القائمة"}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-xl text-white/45 transition hover:bg-white/8 hover:text-white"
          >
            <Icon name="menu" className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4">
          {GROUP_ORDER.map((group) => {
            const items = nav.filter((item) => item.group === group);
            if (items.length === 0) return null;
            return (
              <div key={group} className="mb-5">
                {!sidebarCompact ? (
                  <p className="mb-2 px-3 text-[9px] font-black text-white/28">{group}</p>
                ) : null}
                <div className="space-y-1">
                  {items.map((item) => (
                    <a
                      key={item.href}
                      href={item.href}
                      title={sidebarCompact ? item.label : undefined}
                      aria-current={isActive(item.href) ? "page" : undefined}
                      className={`relative flex items-center gap-3 rounded-[14px] px-3 py-2.5 text-[11px] font-bold transition ${
                        isActive(item.href)
                          ? "bg-white text-slate-950 shadow-[0_10px_28px_rgba(0,0,0,.16)]"
                          : "text-white/58 hover:bg-white/7 hover:text-white"
                      } ${sidebarCompact ? "justify-center" : ""}`}
                    >
                      <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
                      {!sidebarCompact ? <span className="flex-1">{item.label}</span> : null}
                      <Badge item={item} badges={badges} floating={sidebarCompact} />
                    </a>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="space-y-1 border-t border-white/10 p-3">
          <a href="/display" target="_blank" rel="noopener"
            className={`flex items-center gap-3 rounded-xl px-3 py-2 text-[10px] font-bold text-white/42 hover:bg-white/6 hover:text-white ${
              sidebarCompact ? "justify-center" : ""
            }`}>
            <Icon name="screen" className="h-4 w-4 shrink-0" />
            {!sidebarCompact ? <span>شاشة الصالة</span> : null}
          </a>
          <a href="/book" target="_blank" rel="noopener"
            className={`flex items-center gap-3 rounded-xl px-3 py-2 text-[10px] font-bold text-white/42 hover:bg-white/6 hover:text-white ${
              sidebarCompact ? "justify-center" : ""
            }`}>
            <Icon name="link" className="h-4 w-4 shrink-0" />
            {!sidebarCompact ? <span>حجز المرضى</span> : null}
          </a>
          {!sidebarCompact ? <InstallApp /> : null}
        </div>

        {session ? (
          <div className="border-t border-white/10 p-3">
            <div className={`flex items-center gap-3 rounded-2xl bg-white/5 p-2.5 ${sidebarCompact ? "justify-center" : ""}`}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/10 text-[10px] font-black">
                {session.username.slice(0, 2)}
              </span>
              {!sidebarCompact ? (
                <>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[10px] font-black">{session.username}</p>
                    <p className="mt-0.5 text-[9px] font-semibold text-white/35">
                      {ROLE_LABEL[session.role as Role] ?? session.role}
                    </p>
                  </div>
                  <button onClick={signOut} aria-label="خروج"
                    className="grid h-8 w-8 place-items-center rounded-xl text-white/35 hover:bg-white/8 hover:text-white">
                    <Icon name="logout" className="h-4 w-4" />
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </aside>

      <div className="min-w-0 flex-1 pb-20 lg:pb-0">
        <header className="sticky top-0 z-30 hidden h-[76px] items-center gap-4 border-b border-slate-200/80 bg-white/92 px-6 backdrop-blur-xl lg:flex">
          <div className="min-w-0">
            <p className="text-[10px] font-black text-slate-400">AQLAN CENTER</p>
            <h1 className="truncate text-base font-black tracking-tight text-slate-950">{title}</h1>
          </div>
          <div className="relative mr-auto w-full max-w-lg">
            <Icon name="search" className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="بحث سريع"
              placeholder="ابحث عن مريض أو موعد أو تقرير…"
              className="h-10 w-full rounded-2xl border border-slate-200 bg-slate-50 pr-10 pl-16 text-[11px] font-semibold text-slate-700 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-4 focus:ring-sky-100"
            />
            <span className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-black text-slate-400">Ctrl K</span>
          </div>
        </header>

        <div className="flex items-center gap-2.5 border-b border-slate-200 bg-white px-3 py-2 lg:hidden">
          <Logo className="h-7 w-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <span className="block truncate text-[10px] font-black text-slate-400">{clinicName}</span>
            <span className="block truncate text-[11px] font-black text-slate-950">{title}</span>
          </div>
          <button onClick={signOut} aria-label="خروج" className="shrink-0 rounded-lg p-1.5 text-slate-400">
            <Icon name="logout" className="h-4 w-4" />
          </button>
        </div>

        {children}
      </div>

      {moreOpen ? (
        <button aria-label="إغلاق القائمة" onClick={() => setMoreOpen(false)}
          className="fixed inset-0 z-20 bg-slate-950/25 backdrop-blur-[1px] lg:hidden" />
      ) : null}

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur lg:hidden">
        {moreOpen ? (
          <div className="max-h-[62vh] overflow-y-auto border-b border-slate-100 p-2">
            {rest.map((item) => (
              <a key={item.href} href={item.href}
                className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-700">
                <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
                <span className="flex-1">{item.label}</span>
                <Badge item={item} badges={badges} />
              </a>
            ))}
            <a href="/display" target="_blank" rel="noopener"
              className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500">
              <Icon name="screen" className="h-[18px] w-[18px] shrink-0" /> شاشة الصالة
            </a>
            <a href="/book" target="_blank" rel="noopener"
              className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500">
              <Icon name="link" className="h-[18px] w-[18px] shrink-0" /> صفحة حجز المرضى
            </a>
            <InstallApp variant="sheet" />
          </div>
        ) : null}

        <div className="flex justify-around">
          {nav.slice(0, 4).map((item) => (
            <a key={item.href} href={item.href} aria-current={isActive(item.href) ? "page" : undefined}
              className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-bold ${
                isActive(item.href) ? "text-slate-950" : "text-slate-400"
              }`}>
              <Icon name={item.icon} className="h-5 w-5" />
              {item.label.replace("لوحة ", "")}
              <Badge item={item} badges={badges} floating />
            </a>
          ))}
          <button onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen}
            className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-bold ${
              moreOpen || restActive ? "text-slate-950" : "text-slate-400"
            }`}>
            <Icon name="menu" className="h-5 w-5" />
            المزيد
            {!moreOpen && restBadges > 0 ? (
              <span className="absolute -top-0.5 left-1/4 rounded-full bg-accent-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                {restBadges}
              </span>
            ) : null}
          </button>
        </div>
      </nav>
    </div>
  );
}

function Badge({ item, badges, floating = false }: {
  item: NavItem;
  badges: { requests: number; lab: number; inventory: number; ortho: number; messages: number };
  floating?: boolean;
}) {
  if (!item.badge) return null;
  const count = badges[item.badge];
  if (!count) return null;
  return (
    <span className={`rounded-full bg-accent-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white ${
      floating ? "absolute -top-0.5 left-1/4" : ""
    }`}>
      {count}
    </span>
  );
}
