import { NextResponse } from "next/server";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { listTreatmentFinancialReferences } from "@/lib/treatment-financial-context-db";

export const dynamic = "force-dynamic";

/** Same visibility boundary as patient invoices; a clinical deep link grants no financial permission. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.patient_balance.view", "finance.invoices.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على حساب هذا المريض.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = Number((await context.params).id);
  if (!Number.isSafeInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (actor.patientScope !== "all" && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على حساب هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    const result = await listTreatmentFinancialReferences(patientId);
    if (!result) return NextResponse.json({ message: "المريض غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json(
      { message: "تعذّر التحقق من المراجع المالية؛ راجع السجل المالي قبل التحصيل." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
