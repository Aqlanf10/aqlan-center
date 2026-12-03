import { NextResponse } from "next/server";
import { arrivalPanel, cashierArrivalProjection } from "@/lib/arrival-panel-db";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (P0-D) لوحة الوصول المالية — قراءةٌ فقط. للاستقبال والمدير والكاشير (من يقبض)، وللطبيب على مرضاه
 * فقط وبلا مال إلا بصلاحية مالية حيّة. الدفع لا يُحجب به دخولٌ ولا نداء.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["patients.view", "visits.view", "finance.patient_balance.view", "finance.payments.collect"],
    forbiddenMessage: "لوحة الوصول ليست من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = Number((await context.params).id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const hasClinicalOrDesk = hasAnyLiveCap(actor, [
    "patients.view",
    "visits.view",
    "clinical.record.view",
    "clinical.ortho.view",
  ]);
  const hasMoneyView = hasAnyLiveCap(actor, ["finance.patient_balance.view", "finance.invoices.view"]);
  if (!hasClinicalOrDesk && !hasMoneyView) {
    return NextResponse.json({ message: "لا تملك صلاحية عرض أرصدة المرضى." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (actor.patientScope !== "all" && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "هذا الملف ليس ضمن نطاق صلاحيتك." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    const includeMoney = hasMoneyView;
    const administrativeOnly = !hasAnyLiveCap(actor, ["clinical.record.view", "clinical.ortho.view"]);
    const panel = await arrivalPanel(patientId, {
      includeMoney,
      ...(administrativeOnly ? { administrativeOnly: true } : {}),
    });
    if (!panel) return NextResponse.json({ message: "المريض غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    const canCollect = includeMoney && hasAnyLiveCap(actor, ["finance.payments.collect"]);
    const cashierProjection = !hasClinicalOrDesk || (session.role === "cashier" && !actor.isOwner);
    const body = { ...(cashierProjection ? cashierArrivalProjection(panel) : panel), canCollect };
    return NextResponse.json(body, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل لوحة الوصول." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
