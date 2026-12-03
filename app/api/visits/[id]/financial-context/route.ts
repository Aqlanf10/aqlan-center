import { NextResponse } from "next/server";
import { canAccessPatient } from "@/lib/patient-access";
import { getClinicalVisit, CLINIC_TIME_ZONE } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { getVisitFinancialContext } from "@/lib/visit-financial-context-db";
import { redactVisitFinancialContext } from "@/lib/visit-financial-context";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";
/** Same patient/date gates as clinical GET; money visibility requires live financial capability. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.record.view", "visits.view", "finance.invoices.view"],
    forbiddenMessage: "ليست لديك صلاحية الاطلاع على سياق الزيارة.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ message: "رقم الزيارة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  try {
    const visit = await getClinicalVisit(id, { actorPartyId: session.partyId ?? null });
    if (!visit) return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    if (visit.patientId !== null && !(await canAccessPatient(session, visit.patientId))) {
      return NextResponse.json({ message: "هذه زيارة مريضٍ ليس من مرضاك." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    if (session.role === "assistant" && clinicDateString(new Date(visit.arrivedAt), CLINIC_TIME_ZONE) !== clinicDateString(new Date(), CLINIC_TIME_ZONE)) {
      return NextResponse.json({ message: "المساعد السريري يعمل على زيارات اليوم وحدها." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    const result = await getVisitFinancialContext(id, visit.patientId);
    if (!result) return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    const canSeeMoney =
      actor.isOwner ||
      actor.effective["finance.invoices.view"] === true ||
      actor.effective["finance.patient_balance.view"] === true;
    return NextResponse.json(redactVisitFinancialContext(result, canSeeMoney), {
      headers: NO_STORE_HEADERS,
    });
  } catch {
    return NextResponse.json({ message: "تعذّر التحقق من مصادر العمل." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
