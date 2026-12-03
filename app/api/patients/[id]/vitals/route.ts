import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, listVitals, recordAudit, recordVitals } from "@/lib/db";
import { normalizeVitals } from "@/lib/medical-history";
import { clinicDateString } from "@/lib/schedule";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const value = Number((await context.params).id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/** (PAT-2) العلامات الحيوية — سجلٌّ بتواريخه لا سطرٌ داخل نص التنبيه. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.view", "clinical.record.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على العلامات الحيوية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم الملف غير صالح." }, 400);
  if (!(await canAccessPatient(session, patientId))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }
  try {
    return jsonNoStore({ vitals: await listVitals(patientId, 30) });
  } catch {
    return jsonNoStore({ message: "فشل تحميل العلامات الحيوية." }, 500);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.edit", "clinical.record.edit"],
    forbiddenMessage: "غير مصرّح لك بتسجيل العلامات الحيوية.",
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
  const parsed = normalizeVitals(body);
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400 });
  const source = body as Record<string, unknown>;
  const recordedDate = source.recordedAt;
  const parsedDate = typeof recordedDate === "string" ? new Date(`${recordedDate}T00:00:00Z`) : null;
  if (recordedDate !== undefined && (typeof recordedDate !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(recordedDate)
    || !parsedDate || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== recordedDate
    || recordedDate < "0001-01-01"
    || recordedDate > clinicDateString(new Date(), CLINIC_TIME_ZONE))) {
    return NextResponse.json({ message: "تاريخ القياس غير صالح أو في المستقبل." }, { status: 400 });
  }
  const medicalAlert = source.medicalAlert;
  if (medicalAlert !== undefined && medicalAlert !== null
    && (typeof medicalAlert !== "string" || medicalAlert.length > 800)) {
    return NextResponse.json({ message: "التنبيه الطبي غير صالح أو طويل جدًا." }, { status: 400 });
  }
  try {
    const saved = await recordVitals(patientId, parsed.value, session.username, {
      recordedDate: recordedDate as string | undefined,
      medicalAlert: medicalAlert as string | null | undefined,
    });
    if (!saved) return NextResponse.json({ message: "المريض غير موجود." }, { status: 404 });
    await recordAudit({
      action: "patient.vitals", entity: "patient", entityId: patientId,
      details: { القراءة: saved.id, الزيارة: saved.visitId },
      actor: session.username, actorRole: session.role,
    });
    // recordVitals commits this exact validated value in the same transaction;
    // it does not normalize it. Omission must not imply an alert removal.
    return jsonNoStore({ ...saved, ...(medicalAlert !== undefined ? { medicalAlert } : {}) }, 201);
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ العلامات الحيوية." }, { status: 500 });
  }
}
