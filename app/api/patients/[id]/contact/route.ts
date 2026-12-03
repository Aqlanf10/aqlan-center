import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { contactConsentStates, getSettingsSafe, listContactConsents, recordAudit, recordContactConsent } from "@/lib/db";
import {
  CONSENT_CHANNEL_LABEL, MANUAL_CONSENT_SOURCES, isConsentChannel, parseConsentMode, type ConsentSource,
} from "@/lib/patient-identity";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const value = Number((await context.params).id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/** (PAT-3) موافقات التواصل: الحالة لكل قناة، ووضع المركز، والسجل المؤرَّخ. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({ anyOf: ["patients.view", "patients.edit", "appointments.view"] });
  if (!gate.ok) return gate.response;
  const { session, actor } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم الملف غير صالح." }, 400);
  if (!(await canAccessPatient(session, patientId))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }
  try {
    const [history, states, settings] = await Promise.all([
      listContactConsents(patientId), contactConsentStates([patientId]), getSettingsSafe(),
    ]);
    return jsonNoStore({
      mode: parseConsentMode(settings["messaging.consent_mode"]),
      states: states.get(patientId),
      history,
      canRecord: hasAnyLiveCap(actor, ["patients.edit", "appointments.create"]),
    });
  } catch {
    return jsonNoStore({ message: "تعذّر تحميل موافقات التواصل." }, 500);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.edit", "appointments.create"],
    forbiddenMessage: "تسجيل موافقة التواصل للإدارة والاستقبال.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم الملف غير صالح." }, 400);
  if (!(await canAccessPatient(session, patientId))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }
  let body: Record<string, unknown>;
  try {
    const raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  if (!isConsentChannel(body.channel)) {
    return jsonNoStore({ message: "اختر القناة: واتساب أو رسائل نصية أو بريد." }, 400);
  }
  if (typeof body.granted !== "boolean") {
    return jsonNoStore({ message: "حدّد: موافق أو غير موافق." }, 400);
  }
  if (!MANUAL_CONSENT_SOURCES.includes(body.source as ConsentSource)) {
    return jsonNoStore({ message: "حدّد كيف أُخذت الموافقة: في المركز، هاتفيًّا، إقرار مكتوب، أو البوابة." }, 400);
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) || null : null;
  try {
    const saved = await recordContactConsent({
      patientId, channel: body.channel, granted: body.granted, source: body.source as ConsentSource,
      note, actor: session.username,
    });
    if (!saved) return jsonNoStore({ message: "المريض غير موجود." }, 404);
    await recordAudit({
      action: "patient.contact_consent", entity: "patient", entityId: patientId,
      details: { القناة: CONSENT_CHANNEL_LABEL[saved.channel], الموافقة: saved.granted ? "منح" : "سحب", المصدر: saved.source },
      actor: session.username, actorRole: session.role,
    });
    return jsonNoStore(saved, 201);
  } catch {
    return jsonNoStore({ message: "تعذّر حفظ الموافقة." }, 500);
  }
}
