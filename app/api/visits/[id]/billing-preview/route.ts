import { NextResponse } from "next/server";
import { ClinicalPlanConflict, previewVisitBilling, visitPatientOf } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (P6 / Slice 84) معاينة استحقاق الزيارة — قراءةٌ فقط، بقرار التوقيع نفسه على الإجراءات المحفوظة.
 * لا يقبل مدخلًا يغيّر المبلغ: الصفر يأتي من قواعد الفوترة وحدها.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (
    liveAccess &&
    !liveAccess.isOwner &&
    !liveAccess.effective["clinical.record.view"] &&
    !liveAccess.effective["finance.invoices.view"]
  ) {
    return NextResponse.json(
      { message: "لا تملك صلاحية معاينة استحقاق هذه الزيارة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const visitId = Number((await context.params).id);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    return NextResponse.json({ message: "رقم الزيارة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    const visit = await visitPatientOf(visitId);
    if (!visit) return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    if (visit.patientId !== null && !(await canAccessPatient(session, visit.patientId))) {
      return NextResponse.json({ message: "هذه زيارة مريضٍ ليس من مرضاك." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    const preview = await previewVisitBilling(visitId);
    if (!preview) return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    return NextResponse.json(preview, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof ClinicalPlanConflict) {
      return NextResponse.json({ message: "بند الخطة المرتبط تغيّر — أعد تحميل الزيارة." }, { status: 409, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ message: "تعذّر حساب معاينة الاستحقاق." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
