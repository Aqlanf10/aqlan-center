import { Icon, type IconName } from "./Icon";

export interface HeaderLink {
  href: string;
  label: string;
  current?: boolean;
}

/**
 * Shared AQLAN Center v2 section header.
 *
 * Keeps old call sites compatible while giving legacy screens the same visual grammar
 * as Patient Workspace, Agenda and Reports.
 */
export function PageHeader({ title, subtitle, links, children, back }: {
  title: string;
  subtitle?: string;
  links?: HeaderLink[];
  children?: React.ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
      {back ? (
        <a
          href={back.href}
          className="mb-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-50 px-2.5 py-1.5 text-[9px] font-black text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
        >
          <Icon name="back" className="h-3.5 w-3.5" />
          {back.label}
        </a>
      ) : null}

      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-[9px] font-black tracking-[.08em] text-sky-700">AQLAN CENTER</p>
          <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950 sm:text-[22px]">{title}</h1>
          {subtitle ? (
            <p className="mt-1 text-[10px] font-semibold leading-5 text-slate-400">{subtitle}</p>
          ) : null}
        </div>
        {children ? <div className="flex shrink-0 flex-wrap gap-2">{children}</div> : null}
      </div>

      {links && links.length > 0 ? (
        <nav className="mt-4 flex flex-wrap gap-1 border-t border-slate-100 pt-3">
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              aria-current={link.current ? "page" : undefined}
              className={`rounded-xl px-3 py-2 text-[9px] font-black transition ${link.current
                ? "bg-slate-950 text-white shadow-sm"
                : "border border-slate-200 bg-white text-slate-500 hover:border-sky-200 hover:bg-sky-50 hover:text-sky-700"
              }`}
            >
              {link.label}
            </a>
          ))}
        </nav>
      ) : null}
    </header>
  );
}

export function ActionButton({ tone = "primary", children, ...rest }: {
  tone?: "primary" | "accent" | "quiet" | "danger";
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const styles = {
    primary: "bg-slate-950 text-white shadow-lg shadow-slate-950/10 hover:bg-slate-800",
    accent: "bg-sky-600 text-white shadow-lg shadow-sky-600/10 hover:bg-sky-700",
    quiet: "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-950",
    danger: "bg-rose-600 text-white shadow-lg shadow-rose-600/10 hover:bg-rose-700",
  }[tone];
  return (
    <button
      {...rest}
      className={`rounded-2xl px-4 py-2.5 text-[10px] font-black transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${rest.className ?? ""}`}
    >
      {children}
    </button>
  );
}

export function StatCard({ label, value, hint, tone = "calm", icon }: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "calm" | "good" | "warn" | "bad";
  icon?: IconName;
}) {
  const styles = {
    calm: "border-slate-200/80 bg-white text-slate-950",
    good: "border-emerald-100 bg-emerald-50/70 text-emerald-800",
    warn: "border-amber-100 bg-amber-50/70 text-amber-800",
    bad: "border-rose-100 bg-rose-50/70 text-rose-800",
  }[tone];
  return (
    <div className={`rounded-[22px] border p-4 shadow-[0_10px_35px_rgba(15,23,42,.035)] ${styles}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[9px] font-black opacity-55">{label}</p>
          <p className="mt-2 truncate text-xl font-black leading-none tracking-tight">{value}</p>
          {hint ? <p className="mt-2 text-[9px] font-semibold leading-4 opacity-55">{hint}</p> : null}
        </div>
        {icon ? (
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-white/70 ring-1 ring-black/5">
            <Icon name={icon} className="h-4 w-4 opacity-60" />
          </span>
        ) : null}
      </div>
    </div>
  );
}
