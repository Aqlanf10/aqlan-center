import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  discardCephAnalysis, getCephStudy, updateCephCalibration, updateCephDiagnosis, updateCephLandmarks,
  type CephCalibrationInput,
} from "@/lib/db";
import { isCephLandmarkCode } from "@/lib/ceph";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const forbidden = () =>
  jsonNoStore({ message: "غير مصرّح لك بالوصول لهذا التحليل." }, 403);

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "patients.documents.view"],
    forbiddenMessage: "غير مصرّح لك بالوصول لهذا التحليل.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const id = await idFrom(context);
  if (!id) return jsonNoStore({ message: "رقم التحليل غير صالح." }, 400);

  try {
    const study = await getCephStudy(id);
    if (!study) return jsonNoStore({ message: "التحليل غير موجود." }, 404);
    if (!(await canAccessPatient(session, study.analysis.patientId, "canViewXrays"))) {
      return forbidden();
    }
    return jsonNoStore(study);
  } catch {
    return jsonNoStore({ message: "تعذّر تحميل التحليل." }, 500);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.edit", "patients.documents.upload"],
    forbiddenMessage: "غير مصرّح لك بالوصول لهذا التحليل.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  const study = await getCephStudy(id);
  if (!study) return NextResponse.json({ message: "التحليل غير موجود." }, { status: 404 });
  if (!(await canAccessPatient(session, study.analysis.patientId, "canUploadXrays"))) {
    return forbidden();
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  try {
    // المعايرة: أربعة أرقام ومسافة حقيقية — كلها لا تنقص واحدة.
    if (source.calibration != null) {
      const c = source.calibration as Record<string, unknown>;
      const x1 = num(c.x1), y1 = num(c.y1), x2 = num(c.x2), y2 = num(c.y2), mm = num(c.mm);
      if (x1 == null || y1 == null || x2 == null || y2 == null || mm == null || mm <= 0) {
        return NextResponse.json(
          { message: "المعايرة تحتاج نقطتين ومسافة حقيقية بالمليمتر." }, { status: 400 },
        );
      }
      const cal: CephCalibrationInput = { x1, y1, x2, y2, mm };
      const done = await updateCephCalibration(id, cal, session.username);
      if (!done.ok) return NextResponse.json({ message: done.message }, { status: 409 });
    }

    // المعالم: دفعة نقاط برموز معلومة.
    if (source.landmarks != null) {
      if (!Array.isArray(source.landmarks)) {
        return NextResponse.json({ message: "المعالم تُرسل مصفوفة." }, { status: 400 });
      }
      const points = (source.landmarks as Record<string, unknown>[])
        .map((raw) => ({
          code: isCephLandmarkCode(raw.code) ? raw.code : null,
          x: num(raw.x), y: num(raw.y),
          source: raw.source === "suggested" ? ("suggested" as const) : ("manual" as const),
        }))
        .filter((p): p is { code: NonNullable<typeof p.code>; x: number; y: number; source: "manual" | "suggested" } =>
          p.code != null && p.x != null && p.y != null);
      const done = await updateCephLandmarks(id, points, session.username);
      if (!done.ok) return NextResponse.json({ message: done.message }, { status: 409 });
    }

    // التشخيص المنظم: النظام يقترح والطبيب يحرر ويعتمد — على المسودة حصراً.
    if (source.diagnosis != null) {
      const d = source.diagnosis as Record<string, unknown>;
      if (typeof d.finalDx !== "string" || !d.finalDx.trim()) {
        return NextResponse.json({ message: "الاستنتاج السيفالومتري لا يُترك فارغًا." }, { status: 400 });
      }
      const done = await updateCephDiagnosis(id, {
        skeletal: typeof d.skeletal === "string" ? d.skeletal : null,
        dental: typeof d.dental === "string" ? d.dental : null,
        softTissue: typeof d.softTissue === "string" ? d.softTissue : null,
        note: typeof d.note === "string" ? d.note : null,
        finalDx: d.finalDx,
      }, session.username);
      if (!done.ok) return NextResponse.json({ message: done.message }, { status: 409 });
    }

    return jsonNoStore({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ التعديل." }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.edit", "patients.documents.upload"],
    forbiddenMessage: "غير مصرّح لك بحذف هذا التحليل.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const id = await idFrom(context);
  if (!id) return jsonNoStore({ message: "رقم التحليل غير صالح." }, 400);

  const study = await getCephStudy(id);
  if (!study) return jsonNoStore({ message: "التحليل غير موجود." }, 404);
  if (!(await canAccessPatient(session, study.analysis.patientId, "canUploadXrays"))) {
    return forbidden();
  }

  let note: string | null = null;
  try {
    const body = (await readJsonBody<Record<string, unknown> | null>(request, JSON_BODY_LIMIT_BYTES));
    if (body && typeof body.note === "string") note = body.note;
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded; /* الرفض بلا ملاحظة جائز */ }

  try {
    const done = await discardCephAnalysis(id, session.username, note);
    if (!done.ok) return jsonNoStore({ message: done.message }, 409);
    return jsonNoStore({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر رفض المسودة." }, { status: 500 });
  }
}
