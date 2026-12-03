import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { closeReferral, getReferral } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { checkReferralClose } from "@/lib/referrals";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * (P3-8) إغلاق الإحالة: «اكتملت» بنتيجتها أو «أُلغيت» بسببٍ مكتوب. مرةً واحدة —
 * المغلقة لا تُعاد فتحها ولا تُغلق ثانية (409).
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.record.edit", "patients.edit", "appointments.edit"],
    forbiddenMessage: "غير مصرّح لك بإغلاق الإحالات.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return jsonNoStore({ message: "رقم إحالة غير صالح." }, 400);

  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const close = checkReferralClose(body ?? {});
  if (!close.ok) return NextResponse.json({ message: close.message }, { status: 400 });

  try {
    const existing = await getReferral(id);
    if (!existing) return NextResponse.json({ message: "لا توجد إحالة بهذا الرقم." }, { status: 404 });
    if (!(await canAccessPatient(session, existing.patientId).catch(() => false))) {
      return NextResponse.json({ message: "غير مصرّح لك بملف هذا المريض." }, { status: 403 });
    }
    const result = await closeReferral({
      id, status: close.value.status, note: close.value.note, actor: session.username, actorRole: session.role,
    });
    if (!result.ok) {
      if (result.reason === "not_found") return NextResponse.json({ message: "لا توجد إحالة بهذا الرقم." }, { status: 404 });
      if (result.reason === "internal") {
        return NextResponse.json({ message: "الإحالة الداخلية تُدار بخطواتها (قبول، حجز، إكمال) لا بالإغلاق المباشر." }, { status: 409 });
      }
      return NextResponse.json({ message: "هذه الإحالة أُغلقت من قبل." }, { status: 409 });
    }
    return jsonNoStore(result.referral);
  } catch {
    return NextResponse.json({ message: "تعذّر تحديث الإحالة. أعد المحاولة." }, { status: 500 });
  }
}
