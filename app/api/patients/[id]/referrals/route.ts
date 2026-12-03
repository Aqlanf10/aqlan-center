import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createInternalReferral, createReferral, listPatientReferrals } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import { checkInternalReferralDraft, checkReferralDraft } from "@/lib/referrals";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

function patientIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** (P3-8) إحالات المريض — يراها كل من يملك الوصول إلى ملفه. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["patients.view", "clinical.record.view", "clinical.ortho.view"],
    forbiddenMessage: "عرض إحالات المريض ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const patientId = patientIdOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم مريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  if (!(await canAccessPatient(session, patientId).catch(() => false))) {
    return NextResponse.json({ message: "غير مصرّح لك بملف هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    return NextResponse.json(await listPatientReferrals(patientId), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الإحالات." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/**
 * (P3-8) إصدار إحالة: خطابٌ باسم طبيبٍ سريري — الطبيب، أو مديرٌ مرتبط بجهة طبيب
 * (الفحص المركزي نفسه الذي يحرس الوصفات). الاستقبال يسجّل النتيجة ولا يصدر الخطاب.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.record.edit", "clinical.ortho.edit"],
    forbiddenMessage: "خطاب الإحالة يصدره الطبيب المعالج — الاستقبال يسجّل نتيجتها فقط.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = patientIdOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم مريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });

  const capability = clinicalCapabilityOf({ role: session.role, doctorPartyId: actor.partyId });
  if (!capability.ok) return NextResponse.json({ message: capability.reason }, { status: 403, headers: NO_STORE_HEADERS });
  if (!(await canAccessPatient(session, patientId).catch(() => false))) {
    return NextResponse.json({ message: "غير مصرّح لك بإحالة هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  /* (REF-1) إحالة داخلية: إلى طبيبٍ في المركز، بسير عملٍ يتتبّع القبول والحجز والإكمال والعودة. */
  if ((body ?? {}).kind === "internal") {
    const internal = checkInternalReferralDraft(body ?? {});
    if (!internal.ok) return NextResponse.json({ message: internal.message }, { status: 400, headers: NO_STORE_HEADERS });
    try {
      const result = await createInternalReferral({
        ...internal.value, patientId, doctorPartyId: capability.partyId,
        actor: session.username, actorRole: session.role,
      });
      if (!result.ok) {
        const messages = {
          no_patient: ["لا يوجد مريض بهذا الرقم.", 404],
          bad_receiver: ["الطبيب المحال إليه غير موجود أو غير نشط.", 400],
          self: ["لا تُحال الحالة إلى المحيل نفسه.", 400],
          bad_link: ["الحالة أو بند الخطة المختار لا يخص هذا المريض.", 400],
        } as const;
        const [message, status] = messages[result.reason];
        return NextResponse.json({ message }, { status, headers: NO_STORE_HEADERS });
      }
      return NextResponse.json(result.referral, { status: 201, headers: NO_STORE_HEADERS });
    } catch {
      return NextResponse.json({ message: "تعذّر حفظ الإحالة. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
    }
  }

  const draft = checkReferralDraft(body ?? {});
  if (!draft.ok) return NextResponse.json({ message: draft.message }, { status: 400, headers: NO_STORE_HEADERS });

  try {
    const referral = await createReferral({
      ...draft.value, patientId, doctorPartyId: capability.partyId,
      actor: session.username, actorRole: session.role,
    });
    if (!referral) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
    return NextResponse.json(referral, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الإحالة. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
