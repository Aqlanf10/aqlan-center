import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, getSettings, listMedicalHistory, listVitals, recordAudit, saveMedicalHistory } from "@/lib/db";
import { deriveAlerts, normalizeMedicalHistory, reviewDue } from "@/lib/medical-history";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const value = Number((await context.params).id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/**
 * (PAT-2) التاريخ الطبي المنظَّم: آخر نسخة وتنبيهاتها، ونسخٌ سابقة، وهل حان وقت المراجعة،
 * وآخر العلامات الحيوية. للطبيب (مرضاه) والاستقبال والمدير — لا للأدوار المالية.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.view", "clinical.record.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على التاريخ الطبي.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم الملف غير صالح." }, 400);
  if (!(await canAccessPatient(session, patientId))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }
  try {
    const [versions, vitals, settings] = await Promise.all([
      listMedicalHistory(patientId), listVitals(patientId), getSettings().catch(() => null),
    ]);
    const latest = versions[0] ?? null;
    const months = Number(settings?.["clinical.medical_history_review_months"]) || 6;
    return jsonNoStore({
      latest,
      versions: versions.map((version) => ({ id: version.id, recordedAt: version.recordedAt, recordedBy: version.recordedBy })),
      alerts: latest ? deriveAlerts(latest) : [],
      review: reviewDue(latest?.recordedAt ?? null, months, clinicDateString(new Date(), CLINIC_TIME_ZONE)),
      vitals,
    });
  } catch {
    return jsonNoStore({ message: "فشل تحميل التاريخ الطبي." }, 500);
  }
}

/** نسخةٌ جديدة من التاريخ الطبي — لا يُعدَّل ما قبلها. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.edit", "clinical.record.edit"],
    forbiddenMessage: "غير مصرّح لك بتحديث التاريخ الطبي.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم الملف غير صالح." }, 400);
  if (!(await canAccessPatient(session, patientId, "canEditPatient"))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const parsed = normalizeMedicalHistory(body);
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400 });
  try {
    const saved = await saveMedicalHistory(patientId, parsed.value, session.username);
    if (!saved) return NextResponse.json({ message: "المريض غير موجود." }, { status: 404 });
    await recordAudit({
      action: "patient.medical_history", entity: "patient", entityId: patientId,
      details: {
        النسخة: saved.id,
        الحساسية: saved.allergies.length,
        الأدوية: saved.medications.length,
        التنبيهات: deriveAlerts(saved).map((alert) => alert.label),
        تأكيد_المريض: saved.patientConfirmed,
      },
      actor: session.username, actorRole: session.role,
    });
    return jsonNoStore(saved, 201);
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ التاريخ الطبي." }, { status: 500 });
  }
}
