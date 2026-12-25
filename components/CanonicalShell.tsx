"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { lazy, Suspense, useEffect, useState } from "react";
import { useClinicName } from "./SettingsProvider";
import { useSessionActions } from "./SessionProvider";
import { Icon, Logo, type IconName } from "./Icon";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { canonicalPageAllowed, canonicalPageFor, canonicalPagesFor, type CanonicalPage } from "@/lib/canonical-navigation";

// The queue module initializes its sound preferences. Load it only on the
// admitted Today home, not in unrelated or legacy patient workspaces.
const CanonicalTodayQueue = lazy(() => import("./today/CanonicalTodayQueue").then(module => ({ default: module.CanonicalTodayQueue })));

/** Visual order and language from the familiar clinic shell. The list is only
 * presentation: a destination comes from the canonical allowlist and is
 * recomputed from the current proven session before it can be displayed. */
const NATIVE_ORDER: ReadonlyArray<{ href: string; icon: IconName; label?: string; mobileLabel?: string }> = [
  { href: "/visits", icon: "tooth", label: "اليوم" },
  { href: "/appointments", icon: "calendar" },
  { href: "/patients", icon: "user" },
  { href: "/my-work", icon: "inbox" },
  { href: "/hr", icon: "briefcase", mobileLabel: "الموظفون" },
  { href: "/ortho", icon: "tooth" },
  { href: "/messages", icon: "chat" },
  { href: "/finance", icon: "wallet", label: "المالية" },
  { href: "/finance/commissions", icon: "wallet", label: "مستحقاتي" },
  { href: "/lab", icon: "flask" },
  { href: "/inventory", icon: "box" },
  { href: "/waiting-list", icon: "inbox" },
  { href: "/recall", icon: "phone" },
  { href: "/requests", icon: "inbox", label: "الطلبات" },
  { href: "/reports", icon: "chart" },
  { href: "/executive", icon: "crown" },
  { href: "/settings", icon: "settings" },
  { href: "/settings/users", icon: "user" },
  { href: "/account", icon: "user" },
];
function chromeItem(page: CanonicalPage) {
  const preferred = NATIVE_ORDER.find(item => item.href === page.href);
  const sectionIcon: IconName = page.href.startsWith("/inventory/") ? "box"
    : page.href.startsWith("/finance/") ? "wallet" : "settings";
  return { ...page, icon: preferred?.icon ?? sectionIcon, label: preferred?.label ?? page.label,
    mobileLabel: preferred?.mobileLabel, order: preferred ? NATIVE_ORDER.indexOf(preferred) : NATIVE_ORDER.length };
}
type ChromeItem = ReturnType<typeof chromeItem>;

/**
 * Keep the familiar right sidebar, desktop header and mobile bottom navigation.
 * Legacy search, action modals, AI and background badge polling are not reused:
 * they are not canonical UI→HTTP journeys. The header search finds permitted
 * destinations only. It cannot infer patient data or grant access.
 */
export function CanonicalShell({ children, clinicTimeZone }: {
  children: React.ReactNode;
  clinicTimeZone: string;
}) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const clinicName = useClinicName();
  const { session, logout } = useSessionActions();
  const [moreOpen, setMoreOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [clock, setClock] = useState({ date: "", time: "" });

  useEffect(() => {
    setSearch("");
    setMoreOpen(false);
  }, [pathname]);
  useEffect(() => {
    const update = () => {
      const date = new Date();
      setClock({
        date: date.toLocaleDateString("ar-YE", { timeZone: clinicTimeZone, weekday: "short", month: "short", day: "numeric" }),
        time: date.toLocaleTimeString("ar-YE", { timeZone: clinicTimeZone, hour: "2-digit", minute: "2-digit", hour12: true }),
      });
    };
    update();
    const timer = setInterval(update, 30_000);
    return () => clearInterval(timer);
  }, [clinicTimeZone]);

  if (!session || !session.canonical) return null;
  const scopes = { role: session.role, patientScope: session.patientScope, appointmentScope: session.appointmentScope, linkedClinician: session.linkedClinician };
  const pages = canonicalPagesFor(session.capabilities, session.isOwner, scopes)
    .map(chromeItem).sort((a, b) => a.order - b.order);
  const current = canonicalPageFor(pathname);
  const ready = current !== null && canonicalPageAllowed(current, session.capabilities, session.isOwner, scopes);
  // Root uses the governed native Today queue, never the legacy business board.
  const home = pathname === "/";
  const isActive = (item: ChromeItem) => current?.href === item.href
    || (current?.href === "/staff-access" && item.href === "/settings/users")
    || (item.href === "/settings" && (current?.href === "/settings/users" || current?.href === "/staff-access") && !pages.some(page => page.href === "/settings/users"))
    || (current?.pattern !== undefined && current.href.startsWith(`${item.href}/`));
  const primary = pages.slice(0, 4);
  const secondary = pages.slice(4);
  const roleLabel = ROLE_LABEL[session.role as Role] ?? session.role;
  // Search can reach a permitted Settings subpage without introducing a duplicate sidebar entry.
  const directory = canonicalPageFor("/settings/users");
  const searchPages = directory && !pages.some(page => page.href === directory.href)
    && canonicalPageAllowed(directory, session.capabilities, session.isOwner, scopes) ? [...pages, chromeItem(directory)] : pages;
  const results = search.trim() ? searchPages.filter(page =>
    `${page.label} ${page.description}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : [];
  async function signOut() {
    await logout();
    router.replace("/login");
  }
  const linkClass = (active: boolean) =>
    `flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${active
      ? "bg-navy-900 text-white shadow-card" : "text-slate-600 hover:bg-navy-50 hover:text-navy-900"}`;
  const identity = (
    <div className="min-w-0 flex-1">
      <p className="truncate text-xs font-bold text-navy-900" data-testid="canonical-display-name">{session.displayName || session.username}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-slate-600">
        {session.isOwner === true
          ? <span data-testid="owner-role-badge" className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 font-black text-amber-900">المالك</span>
          : <span>{roleLabel}</span>}
      </p>
    </div>
  );

  return (
    <div dir="rtl" className="min-h-full lg:flex print:block" data-testid="canonical-shell">
      <aside className="hidden w-60 shrink-0 border-l border-slate-200 bg-white lg:flex lg:flex-col print:hidden" data-testid="canonical-native-sidebar">
        <div className="flex items-start gap-2.5 border-b border-slate-100 p-4">
          <Logo className="mt-0.5 h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <p className="text-[13px] font-bold leading-tight text-navy-900">{clinicName}</p>
            <p className="mt-0.5 text-[10px] font-semibold text-slate-600">نظام إدارة المركز الطبي</p>
          </div>
        </div>
        <nav aria-label="شاشات الهوية الموحّدة" className="flex-1 space-y-0.5 p-3">
          {pages.map(item => (
            <Link key={item.href} href={item.href} prefetch={false}
              aria-current={isActive(item) ? "page" : undefined} className={linkClass(isActive(item))}>
              <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
              <span className="flex-1">{item.label}</span>
            </Link>
          ))}
        </nav>
        <div className="border-t border-slate-100 p-3">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy-100 text-[11px] font-bold text-navy-800">{session.username.slice(0, 2)}</span>
            {identity}
            <button type="button" onClick={() => void signOut()} aria-label="تسجيل الخروج" title="تسجيل الخروج"
              className="min-h-11 shrink-0 rounded-lg px-2 text-slate-600 hover:bg-slate-100 hover:text-slate-700">
              <Icon name="logout" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-0 print:block print:pb-0">
        <header className="sticky top-0 z-30 hidden items-center justify-between gap-4 border-b border-slate-200 bg-white/80 px-6 py-2.5 backdrop-blur-md lg:flex print:hidden" data-testid="canonical-native-header">
          <div className="relative flex w-80 max-w-sm items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-1.5">
            <Icon name="search" className="h-4 w-4 shrink-0 text-slate-600" />
            <input type="search" value={search} onChange={event => setSearch(event.target.value)} aria-label="بحث عن شاشة مسموحة" placeholder="بحث عن شاشة..."
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-700 outline-none" />
            {search.trim() ? (
              <div className="absolute inset-x-0 top-full z-50 mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-card">
                {results.length ? results.map(item => (
                  <Link key={item.href} href={item.href} prefetch={false} className={linkClass(false)}>
                    <Icon name={item.icon} className="h-4 w-4 shrink-0" />{item.label}
                  </Link>
                )) : <p role="status" className="p-2 text-xs text-slate-600">لا توجد شاشة متاحة بهذا الاسم.</p>}
              </div>
            ) : null}
          </div>
          {clock.date ? <div className="flex items-center gap-1.5 rounded-xl border border-slate-100 bg-slate-50 px-3 py-1 text-xs font-bold text-slate-600">
            <Icon name="clock" className="h-3.5 w-3.5" /><span>{clock.date}</span><span className="text-slate-300">·</span><span className="text-navy-900">{clock.time}</span>
          </div> : null}
        </header>
        <div className="sticky top-0 z-30 flex items-center gap-2.5 border-b border-slate-200 bg-white px-3 py-2 lg:hidden print:hidden" data-testid="canonical-native-mobile-header">
          <Logo className="h-7 w-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[11px] font-bold text-navy-900">{clinicName}</p>
            <p className="truncate text-[10px] text-slate-600">{session.displayName || session.username} · {session.isOwner === true ? "المالك" : roleLabel}</p>
          </div>
          <button type="button" onClick={() => void signOut()} aria-label="تسجيل الخروج" className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100">
            <Icon name="logout" className="h-4 w-4" />
          </button>
        </div>
        <div className="min-w-0 flex-1">
          {home && pages.some(page => page.href === "/visits") ? (
            <main dir="rtl" className="min-w-0 flex-1"><Suspense fallback={<p role="status" className="p-4 text-sm text-slate-600">جارٍ تحميل قائمة اليوم…</p>}><CanonicalTodayQueue /></Suspense></main>
          ) : ready ? children : (
            <section aria-labelledby="canonical-workspace-title" className="mx-auto max-w-7xl space-y-4 p-4 pb-16" data-testid="canonical-workspace">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
                <h1 id="canonical-workspace-title" className="text-lg font-black text-navy-900">مرحبًا {session.displayName || session.username}</h1>
                {home ? <p className="mt-1 text-xs text-slate-600">اختر القسم المطلوب لإدارة المركز.</p> : null}
              </div>
              {!home ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                هذه الشاشة لم تُنقل بعد إلى الهوية الموحّدة، أو لا تملك صلاحيتها. اختر من الشاشات المتاحة أدناه.
              </p> : null}
              {pages.length ? (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {pages.map(item => (
                    <li key={item.href}>
                      <Link href={item.href} prefetch={false} className="flex min-h-11 items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-card hover:border-navy-300">
                        <Icon name={item.icon} className="mt-0.5 h-5 w-5 shrink-0 text-navy-900" />
                        <span className="min-w-0"><span className="block text-sm font-bold text-navy-900">{item.label}</span><span className="mt-1 block text-xs text-slate-600">{item.description}</span></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p role="note" className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">لا توجد شاشة متاحة لصلاحياتك الحالية بعد. راجع إدارة المركز.</p>}
            </section>
          )}
        </div>
      </div>
      {moreOpen ? <button type="button" aria-label="إغلاق القائمة" onClick={() => setMoreOpen(false)} className="fixed inset-0 z-20 bg-navy-900/20 lg:hidden" /> : null}
      <nav aria-label="تنقّل الهاتف" data-testid="canonical-native-mobile-nav" className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden print:hidden">
        {moreOpen ? (
          <div id="canonical-more-navigation" className="max-h-[calc(100dvh-5rem-env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain border-b border-slate-100 p-2">
            {secondary.map(item => <Link key={item.href} href={item.href} prefetch={false} className={linkClass(isActive(item))} aria-current={isActive(item) ? "page" : undefined} onClick={() => setMoreOpen(false)}>
              <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" /><span className="flex-1">{item.label}</span>
            </Link>)}
            <a href="/display" target="_blank" rel="noopener" className={linkClass(false)}><Icon name="screen" className="h-[18px] w-[18px]" />شاشة الصالة</a>
            <a href="/book" target="_blank" rel="noopener" className={linkClass(false)}><Icon name="link" className="h-[18px] w-[18px]" />صفحة حجز المرضى</a>
          </div>
        ) : null}
        <div className="flex justify-around">
          {primary.map(item => <Link key={item.href} href={item.href} prefetch={false} aria-current={isActive(item) ? "page" : undefined}
            className={`relative flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-bold ${isActive(item) ? "text-navy-900" : "text-slate-600"}`}>
            <Icon name={item.icon} className="h-5 w-5" /><span>{item.mobileLabel ?? item.label}</span>
          </Link>)}
          <button type="button" onClick={() => setMoreOpen(open => !open)} aria-expanded={moreOpen} aria-controls={moreOpen ? "canonical-more-navigation" : undefined} className={`flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-bold ${moreOpen || secondary.some(isActive) ? "text-navy-900" : "text-slate-600"}`}>
            <Icon name="menu" className="h-5 w-5" /> المزيد
          </button>
        </div>
      </nav>
    </div>
  );
}
