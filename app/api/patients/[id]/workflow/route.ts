import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, patientWorkflow } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { canAccessPatient } from "@/lib/patient-access";
import { projectPlannedVisitRebooking } from "@/lib/planned-visit-projection";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/**
 * ملخص رحلة المريض — الاستعلام الوحيد الذي يحتاجه رأس ملف المريض.
 *
 * والمال هنا يُفحص بالصلاحية الحيّة في الخادم: من لا يملك صلاحية مالية حيّة
 * يصله الملخص بلا أرصدة.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.record.view", "clinical.ortho.view", "visits.view"],
    forbiddenMessage: "عرض ملخص رحلة المريض ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  if (session.role === "reception" && !hasAnyLiveCap(actor, ["clinical.record.view", "clinical.ortho.view"])) {
    return NextResponse.json(
      { message: "استخدم ملخص الاستقبال لهذا المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const patientId = await idFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم ملف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });

  // عزل الطبيب (§٣٩): مرضاه فقط — الفحص في الخادم قبل أي استعلام مالي.
  if (!(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const summary = await patientWorkflow(patientId, today);
    if (!summary.patient) {
      return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const canSeeCases = hasAnyLiveCap(actor, ["clinical.record.view", "clinical.ortho.view"]);
    const caseProjection = {
      assessmentCases: canSeeCases ? summary.assessmentCases : [],
      legacyCases: canSeeCases ? summary.legacyCases : [],
    };
    const maySeeFinancial = hasAnyLiveCap(actor, ["finance.patient_balance.view", "finance.invoices.view"]);
    const canSeePlans = hasAnyLiveCap(actor, ["clinical.plans.view", "clinical.ortho.view"]);
    const canSeeAppointments = hasAnyLiveCap(actor, ["appointments.view"]);

    /* (P0-F) المساعد السريري أو من لا يملك الخطط/المواعيد: رأس الملف وفق صلاحياته الحيّة فقط. */
    if (session.role === "assistant" && !actor.isOwner) {
      return NextResponse.json({
        ...summary,
        ...caseProjection,
        today,
        timeZone: CLINIC_TIME_ZONE,
        nextAppointment: null,
        plannedVisits: [],
        activePlans: [],
        financial: null,
        canSeeFinancial: false,
      }, { headers: NO_STORE_HEADERS });
    }

    return NextResponse.json({
      ...summary,
      ...caseProjection,
      today,
      timeZone: CLINIC_TIME_ZONE,
      nextAppointment: canSeeAppointments ? summary.nextAppointment : null,
      activePlans: canSeePlans ? summary.activePlans : [],
      plannedVisits: canSeePlans
        ? summary.plannedVisits.map((visit) => projectPlannedVisitRebooking(visit, session))
        : [],
      financial: maySeeFinancial ? summary.financial : null,
      canSeeFinancial: maySeeFinancial,
    }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل ملخص المريض." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
