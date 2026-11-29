import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { getOrthoCase, getPatient, recordAudit } from "@/lib/db";
import { createOrGetDraftAdjustment } from "@/lib/ortho-adjustment-photos-db";
import { resolveSessionOrthoPermissions, logOrthoPrivacyAudit } from "@/lib/ortho-privacy-db";
import { clinicDateString } from "@/lib/schedule";
import * as dbMod from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * POST /api/ortho/[id]/adjustments/draft
 * Creates (or idempotently returns) a stable server-backed draft adjustment ID
 * BEFORE chairside photos are captured/uploaded, linked to the real active visit when present.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  const { id } = await context.params;
  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ message: "رقم حالة التقويم غير صالح." }, { status: 400 });
  }

  const today = clinicDateString(new Date(), dbMod.CLINIC_TIME_ZONE);
  const orthoCase = await getOrthoCase(caseId, today);
  if (!orthoCase) {
    return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404 });
  }

  if (!(await canAccessPatient(session, orthoCase.patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول إلى ملف هذا المريض." }, { status: 403 });
  }

  const patient = await getPatient(orthoCase.patientId);
  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(orthoCase.patientId),
    caseId: String(caseId),
    caseNumber: patient?.patientNumber
      ? `ORT-${patient.patientNumber}-${orthoCase.id}`
      : `ORT-${orthoCase.id}`,
    doctorName: orthoCase.responsibleDoctorName ?? undefined,
  });

  const canCreateDraft =
    perms.isOwner ||
    perms.permissions["ortho.adjustments.record"] ||
    perms.permissions["ortho.photo.upload"] ||
    perms.permissions["ortho.data.blind_create"];

  if (!perms.permissions["ortho.module.access"] || !canCreateDraft) {
    await logOrthoPrivacyAudit({
      actorId: String(session.userId),
      actorName: session.username,
      actorRole: session.role,
      action: "denied_attempt",
      permissionKey: "ortho.adjustments.record",
      scopeType: "case",
      scopeValue: String(caseId),
      details: "Blocked draft adjustment creation",
    });
    return NextResponse.json({ message: "لا تملك صلاحية إنشاء مسودة جلسة شدّة أو رفع صورها." }, { status: 403 });
  }

  let body: {
    clientRequestKey?: string;
    doneOn?: string;
    phase?: string;
    performingDoctor?: string;
    visitId?: number | null;
  };
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (err) {
    return bodyErrorResponse(err) ?? NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400 });
  }

  const clientRequestKey = String(body.clientRequestKey ?? "").trim();
  if (!clientRequestKey) {
    return NextResponse.json(
      { message: "مفتاح عدم التكرار (clientRequestKey) مطلوب لإنشاء مسودة الشدّة." },
      { status: 400 },
    );
  }

  const result = await createOrGetDraftAdjustment({
    caseId,
    clientRequestKey,
    doneOn: body.doneOn ?? null,
    phase: body.phase ?? null,
    performingDoctor: body.performingDoctor ?? session.username,
    recordedBy: session.username,
    visitId: typeof body.visitId === "number" ? body.visitId : null,
  });

  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }

  if (!result.idempotentHit) {
    await recordAudit({
      action: "ortho.adjustment.draft_create",
      entity: "ortho_adjustment",
      entityId: result.adjustmentId,
      details: {
        caseId,
        patientId: result.patientId,
        visitId: result.visitId,
        performingDoctor: result.performingDoctor,
      },
      actor: session.username,
      actorRole: session.role,
    });
  }

  return NextResponse.json(
    {
      ok: true,
      idempotentHit: result.idempotentHit,
      adjustmentId: result.adjustmentId,
      sessionId: `adj-${result.adjustmentId}`,
      caseId: result.caseId,
      patientId: result.patientId,
      visitId: result.visitId,
      doneOn: result.doneOn,
      isDraft: result.isDraft,
      performingDoctor: result.performingDoctor,
    },
    { status: result.idempotentHit ? 200 : 201 },
  );
}
