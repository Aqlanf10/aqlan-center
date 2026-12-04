"use client";

import Link from "next/link";
import { FinanceNavigation } from "@/components/FinanceNavigation";
import { InsuranceSettingsWorkspace } from "@/components/finance/InsuranceSettingsWorkspace";
import { useSession } from "@/components/SessionProvider";

export default function InsuranceSettingsPage() {
  const session = useSession();
  const isCanonical = session?.canonical === true;
  const canManageInsurance = isCanonical
    ? session?.isOwner === true || Boolean(session?.capabilities?.includes("finance.parties.manage"))
    : session?.role === "admin";
  const canViewReceivables = isCanonical && (session?.isOwner === true || Boolean(session?.capabilities?.includes("reports.financial.view")));
  const canViewShifts = isCanonical && (session?.isOwner === true || Boolean(session?.capabilities?.includes("finance.shifts.view")));

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6" dir="rtl">
      {isCanonical ? (
        <nav aria-label="التنقل المالي الموحّد" className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
          {canViewShifts ? (
            <Link href="/finance" className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200">
              الصندوق والورديات
            </Link>
          ) : null}
          {canViewReceivables ? (
            <Link href="/finance/insurance" className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200">
              ذمم شركات التأمين
            </Link>
          ) : null}
          <span className="rounded-xl bg-navy-900 px-3 py-1.5 text-xs font-bold text-white">
            إعدادات شركات التأمين
          </span>
        </nav>
      ) : (
        <FinanceNavigation currentHref="/finance/insurance/settings" />
      )}
      <InsuranceSettingsWorkspace isAdmin={canManageInsurance} />
    </div>
  );
}
