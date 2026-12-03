import { NextResponse } from "next/server";
import { patientLegacyOnboarding } from "@/lib/legacy-onboarding-db";
import { canAccessPatient } from "@/lib/patient-access";
import { doctorOwnsPatient } from "@/lib/db";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/** (P1-A) قائمة تهيئة مريض التقويم السابق — قراءةٌ فقط، بلا مبالغ. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "clinical.record.view", "patients.view"],
    forbiddenMessage: "عرض تهيئة الحالة السابقة ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = Number((await context.params).id);
  const requestedCase = new URL(request.url).searchParams.get("caseId");
  const caseId = requestedCase === null ? undefined : Number(requestedCase);
  if (!Number.isSafeInteger(patientId) || patientId <= 0
    || caseId !== undefined && (!Number.isSafeInteger(caseId) || caseId <= 0)) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    const onboarding = await patientLegacyOnboarding(patientId, caseId);
    // Clinical classification remains visible through the existing patient gate.
    // Plan/item/document identities require live plan/financial read capability + patient ownership when scoped.
    let canReadSources = hasAnyLiveCap(actor, [
      "clinical.plans.view",
      "finance.patient_balance.view",
      "finance.invoices.view",
    ]);
    if (canReadSources && actor.patientScope !== "all") {
      canReadSources = !!actor.partyId && await doctorOwnsPatient(actor.partyId, patientId).catch(() => false);
    }
    if (onboarding && !canReadSources) {
      onboarding.financialReference = { state: "restricted", sources: [], clinicalCaseIds: [], hasRecordedSchedule: false };
      onboarding.steps = onboarding.steps.filter((step) => step.key === "baseline");
      onboarding.complete = false;
      onboarding.warning = "تفاصيل المرجع المالي غير متاحة بصلاحيتك؛ لا يمكن تأكيد اكتمال التهيئة من هذه الشاشة.";
    }
    return NextResponse.json({ onboarding }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تهيئة الحالة السابقة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
