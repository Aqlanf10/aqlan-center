import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  createCephAnalysis, listPatientCephAnalyses,
  type CephPhase,
} from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * تحليلات السيفالومتري لمريض.
 *
 * القراءة لأي من يدخل البرنامج — القياسات تُقرأ ولا تُخفى عن من يعالج. والفتح
 * أيضًا مفتوح، لأن فتح مسودة ليس قرارًا سريريًا: الاعتماد هو القرار، وهو محروس
 * في مساره بشروطه (معايرة + معالم كاملة + توقيع).
 */

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "patients.documents.view"],
    forbiddenMessage: "غير مصرّح لك بالوصول لتحليلات هذا المريض.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await canAccessPatient(session, patientId, "canViewXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول لتحليلات هذا المريض." }, { status: 403 });
  }
  const orthoPerms = await resolveSessionOrthoPermissions(session, {
    patientId: String(patientId),
    section: "measurements",
    tab: "ceph",
    field: "measurements_ceph",
    operation: "read",
  });
  if (
    !orthoPerms.isOwner &&
    (!orthoPerms.permissions["ortho.module.access"] || !orthoPerms.fieldMatrix.measurements_ceph.canRead)
  ) {
    return NextResponse.json({ message: "لا تملك صلاحية عرض القياسات السيفالومترية لهذا المريض." }, { status: 403 });
  }

  try {
    const analyses = await listPatientCephAnalyses(patientId);
    return jsonNoStore({ analyses });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تحليلات السيفالو." }, { status: 500 });
  }
}

const PHASES: CephPhase[] = ["pretreatment", "during", "posttreatment", "followup"];

const dateOrNull = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : v;
};

const textOrNull = (v: unknown, cap: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, cap) : null;
};

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.edit", "patients.documents.upload"],
    forbiddenMessage: "غير مصرّح لك بفتح تحليل سيفالو لهذا المريض.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await canAccessPatient(session, patientId, "canUploadXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بفتح تحليل سيفالو لهذا المريض." }, { status: 403 });
  }
  const orthoPerms = await resolveSessionOrthoPermissions(session, {
    patientId: String(patientId),
    section: "measurements",
    tab: "ceph",
    field: "measurements_ceph",
    operation: "create",
  });
  if (
    !orthoPerms.isOwner &&
    (!orthoPerms.permissions["ortho.module.access"] || !orthoPerms.permissions["ortho.measurement.perform"])
  ) {
    return NextResponse.json({ message: "لا تملك صلاحية إجراء القياسات السيفالومترية." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const documentId = Number(source.documentId);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    return NextResponse.json({ message: "اختر الشععة التي سيُرسم عليها." }, { status: 400 });
  }

  const phase = PHASES.includes(source.phase as CephPhase) ? (source.phase as CephPhase) : "pretreatment";
  const orthoCaseId = Number.isInteger(source.orthoCaseId) && Number(source.orthoCaseId) > 0
    ? Number(source.orthoCaseId) : null;

  // تحذير التكرار (لا منع): نفس الشععة قد تُعاد لسبب مشروع — كتحليلٍ آخر أو
  // تصحيحٍ بعد رفض، لكن الطبيب يُنذَر قبل أن يفتح.
  const existing = await listPatientCephAnalyses(patientId);
  const sameDoc = existing.filter((a) => a.documentId === documentId);
  const duplicateWarning = sameDoc.length > 0
    ? `للهذه الشععة ${sameDoc.length} دراسة سابقة (${sameDoc.map((a) => `#${a.id}`).join("، ")}) — تابع إن كان ذلك مقصودًا.`
    : null;

  try {
    const created = await createCephAnalysis({
      patientId, documentId, createdBy: session.username,
      orthoCaseId,
      phase,
      xrayDate: dateOrNull(source.xrayDate),
      device: textOrNull(source.device, 120),
      refSet: textOrNull(source.refSet, 60),
    });
    if (!created.ok) return jsonNoStore({ message: created.message }, 409);
    return jsonNoStore({ id: created.id, duplicateWarning }, 201);
  } catch {
    return NextResponse.json({ message: "تعذّر فتح التحليل. تأكد من المستند." }, { status: 500 });
  }
}
