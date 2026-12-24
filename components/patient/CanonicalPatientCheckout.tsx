"use client";

import { useSession } from "@/components/SessionProvider";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { canOpenGovernedCheckout } from "@/lib/reception-handoff";
import { TodayVisitTab } from "./TodayVisitTab";

/** Use only the exact, signed-visit mode. Never supply a workflow, an open
 * clinical editor or lastVisit fallback to the front desk. */
export function CanonicalPatientCheckout({ patientId, patientName, visitId }: {
  patientId: number; patientName: string; visitId: number;
}) {
  const session = useSession();
  if (!session || !canOpenGovernedCheckout(session) || !Number.isSafeInteger(patientId) || patientId <= 0
    || !Number.isSafeInteger(visitId) || visitId <= 0 || visitId > 2147483647) {
    return <p role="alert">تعذّر التحقق من صلاحية التحصيل لهذه الزيارة.</p>;
  }
  const owner = JSON.stringify([session.username, session.role, session.isOwner, session.patientScope, session.capabilities, patientId, visitId]);
  return <TodayVisitTab key={owner} patientId={patientId} patientName={patientName}
    summary={null} visits={[]} base={CLINIC_BASE_CURRENCY} requestedCheckoutVisitId={visitId}
    receiptAllowed={session.isOwner === true || session.capabilities?.some(c => c === "finance.receipts.print-own" || c === "finance.receipts.print-all") === true}
    canCollect onVisitStarted={() => {}} onChanged={() => {}} />;
}
