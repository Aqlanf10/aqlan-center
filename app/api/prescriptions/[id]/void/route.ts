import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getPrescription, voidPrescription } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { checkVoidReason } from "@/lib/prescription";
import { clinicalCapabilityOf, isIssuingClinician } from "@/lib/clinical-identity";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * إبطال وصفة — بسببٍ مكتوب لا حذف.
 *
 * المريض خرج بنسخته فتعديل المحفوظ يجعل نسختين يقولان شيئين؛ والصحيح إبطالٌ
 * موثَّق بالسبب واسم من أبطل، ثم وصفةٌ جديدة تصدر مكانها.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.prescriptions.create"],
    forbiddenMessage: "إبطال الوصفات يتطلب صلاحية إصدار الوصفات.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم وصفة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const check = checkVoidReason(body.reason);
  if (!check.ok) {
    return NextResponse.json({ message: check.reason }, { status: 400, headers: NO_STORE_HEADERS });
  }

  /* العزل قبل الإبطال: وصفة مريض زميلٍ لا تُبطل — تُحلّ لمريضها وتُفحص الملكية. */
  const prescription = await getPrescription(id).catch(() => null);
  if (!prescription) {
    return NextResponse.json({ message: "الوصفة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, prescription.patientId))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بإبطال وصفة هذا المريض (عزل الكادر السريري)." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const capability = clinicalCapabilityOf({ role: session.role, doctorPartyId: actor.partyId });
  if (!capability.ok) {
    return NextResponse.json(
      { message: `إبطال الوصفات يقتضي هوية مُصدر سريرية: ${capability.reason}` },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const issuer = { partyId: capability.partyId, username: session.username };
  if (!isIssuingClinician(prescription, issuer)) {
    const issuedBy =
      prescription.doctorPartyId != null
        ? `أصدرها طبيب آخر (جهة #${prescription.doctorPartyId})`
        : `أصدرها حساب «${prescription.createdBy}»`;
    return NextResponse.json(
      {
        message: `لا يُبطل وصفةً إلا مُصدرها — هذه الوصفة ${issuedBy}. الوصول إلى المريض لا يمنح حق إبطال وصفة زميل؛ عالِج الأمر مع مُصدرها أو عبر صلاحية صريحة من الإدارة.`,
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await voidPrescription(
      {
        id,
        reason: check.reason,
        actor: session.username,
        issuingDoctorPartyId: prescription.doctorPartyId ?? null,
        patientId: prescription.patientId,
      },
      capability.partyId,
    );
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 409, headers: NO_STORE_HEADERS });
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر إبطال الوصفة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
