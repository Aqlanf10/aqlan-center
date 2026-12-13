import type { CanonicalPage } from "@/lib/canonical-navigation";

/** Safe landing and fallback for pages not admitted by the canonical registry. */
export function CanonicalWorkspace({ pathname, displayName, pages }: {
  pathname: string;
  displayName: string;
  pages: readonly CanonicalPage[];
}) {
  return (
    <section aria-labelledby="canonical-workspace-title" className="mx-auto max-w-3xl space-y-4" data-testid="canonical-workspace">
      <h1 id="canonical-workspace-title" className="text-lg font-black text-navy-900">مرحبًا {displayName}</h1>
      {pathname !== "/" ? (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          هذه الشاشة لم تُنقل بعد إلى الهوية الموحّدة، أو لا تملك صلاحيتها. اختر من الشاشات المتاحة أدناه.
        </p>
      ) : null}
      {pages.length ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {pages.map(page => (
            <li key={page.href}>
              <a href={page.href} className="block min-h-11 rounded-2xl border border-slate-200 bg-white p-4 shadow-card hover:border-navy-300">
                <span className="block text-sm font-bold text-navy-900">{page.label}</span>
                <span className="mt-1 block text-xs text-slate-600">{page.description}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p role="note" className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
          لا توجد شاشة متاحة لصلاحياتك الحالية بعد. راجع إدارة المركز.
        </p>
      )}
      <p className="text-xs text-slate-600">بقية شاشات المركز تُنقل إلى الهوية الموحّدة تباعًا؛ ما لم يُنقل بعد لا يظهر هنا.</p>
    </section>
  );
}
