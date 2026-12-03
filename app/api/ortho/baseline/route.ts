import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, recordOrthoBaseline } from "@/lib/db";
import { checkBaselineDraft } from "@/lib/ortho-baseline";
import { clinicDateString } from "@/lib/schedule";
import { canAccessPatient } from "@/lib/patient-access";
import { idOf, json, readBody } from "@/lib/case-route";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    allOf: ["clinical.ortho.view", "clinical.ortho.edit"],
    forbiddenMessage: "تسجيل الحالة السابقة يتطلب صلاحية تعديل حالات التقويم.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const read = await readBody(request);
  if (!read.ok) return read.response;
  const patientId = idOf(String(read.body.patientId ?? ""));
  if (!patientId) return json("اختر المريض أولًا.", 400);
  if (!(await canAccessPatient(session, patientId).catch(() => false))) {
    return json("غير مصرّح لك بملف هذا المريض.", 403);
  }

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const draft = checkBaselineDraft(read.body, today);
  if (!draft.ok) return json(draft.message, 400);
  if (
    draft.value.planId !== null &&
    ((!actor.isOwner && !actor.effective["clinical.plans.view"]) ||
      !(await canAccessPatient(session, patientId, "canViewPlans").catch(() => false)))
  ) {
    return json("عرض خطط العلاج غير مفعّل لحسابك.", 403);
  }
  const responsibleDoctorId = draft.value.responsibleDoctorId
    ?? (session.role === "doctor" ? session.partyId ?? null : null);

  try {
    const result = await recordOrthoBaseline({
      ...draft.value, responsibleDoctorId, patientId, actor: session.username, actorRole: session.role,
    });
    if (!result.ok) {
      const messages = {
        no_patient: ["لا يوجد مريض بهذا الرقم.", 404],
        open_case: ["للمريض حالة تقويم مفتوحة سلفًا — اللقطة السابقة تُسجَّل لمريضٍ بلا حالة جارية.", 409],
        bad_doctor: ["الطبيب المسؤول يجب أن يكون طبيبًا مسجّلًا نشطًا.", 400],
        bad_plan: ["الخطة لا تخص هذا المريض.", 400],
        bridge_conflict: ["للمريض حالة تقويم أولية (فاتورة أو علاج بدأ قبل النظام) بموضعٍ مختلف أو متعدّدة — راجعها قبل تسجيل اللقطة السابقة.", 409],
      } as const;
      const [message, status] = messages[result.reason];
      return json(message, status);
    }
    return NextResponse.json({ id: result.id }, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return json("تعذّر تسجيل الحالة السابقة. أعد المحاولة.", 500);
  }
}
