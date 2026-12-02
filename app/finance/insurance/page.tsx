import { redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { CLINIC_TIME_ZONE } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { FinanceNavigation } from "@/components/FinanceNavigation";
import { InsuranceReceivablesWorkspace } from "@/components/finance/InsuranceReceivablesWorkspace";

export const dynamic = "force-dynamic";

export default async function InsuranceFinancePage() {
  const session = await requireSession();
  if (!session) redirect("/login");
  if (session.role !== "admin" && session.role !== "accountant") {
    redirect("/");
  }
  const todayIso = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6" dir="rtl">
      <FinanceNavigation currentHref="/finance/insurance" />
      <InsuranceReceivablesWorkspace isAdmin={session.role === "admin"} todayIso={todayIso} />
    </main>
  );
}
