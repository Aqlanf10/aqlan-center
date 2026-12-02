import { redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { FinanceNavigation } from "@/components/FinanceNavigation";
import { InsuranceSettingsWorkspace } from "@/components/finance/InsuranceSettingsWorkspace";

export const dynamic = "force-dynamic";

export default async function InsuranceSettingsPage() {
  const session = await requireSession();
  if (!session) redirect("/login");
  if (session.role !== "admin" && session.role !== "accountant") {
    redirect("/");
  }
  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6" dir="rtl">
      <FinanceNavigation currentHref="/finance/insurance/settings" />
      <InsuranceSettingsWorkspace isAdmin={session.role === "admin"} />
    </main>
  );
}
