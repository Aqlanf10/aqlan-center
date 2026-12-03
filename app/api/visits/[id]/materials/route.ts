import { NextResponse } from "next/server";
import { visitMaterialMovements, visitPatientOf } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (P4 / Slice 82) المواد المصروفة على الزيارة — قراءةٌ بالكميات فقط (بلا أسعار تكلفة) من inventory_movements.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (liveAccess && !liveAccess.isOwner && !liveAccess.effective["clinical.record.view"]) {
    return NextResponse.json(
      { message: "لا تملك صلاحية الاطلاع على مواد الزيارة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const visitId = Number((await context.params).id);
  if (!Number.isInteger(visitId) || visitId <= 0) {
    return NextResponse.json({ message: "رقم الزيارة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    const visit = await visitPatientOf(visitId);
    if (!visit) {
      return NextResponse.json({ message: "الزيارة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    /* كقراءة الزيارة نفسها: زيارة مريضٍ ليس من مرضى الطبيب لا تُفتح، والزيارة الحرّة مفتوحة. */
    if (visit.patientId !== null && !(await canAccessPatient(session, visit.patientId))) {
      return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على مواد هذه الزيارة." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ patientId: visit.patientId, lines: await visitMaterialMovements(visitId) }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل مواد الزيارة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
