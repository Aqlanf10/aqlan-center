import { NextResponse } from "next/server";
import { duplicateCephAnalysis, getCephStudy } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.edit", "patients.documents.upload"],
    forbiddenMessage: "غير مصرّح لك بفتح نسخة عن هذا التحليل.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const { id: raw } = await context.params;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });
  }

  const study = await getCephStudy(id);
  if (!study) {
    return NextResponse.json({ message: "التحليل غير موجود." }, { status: 404 });
  }
  if (!(await canAccessPatient(session, study.analysis.patientId, "canUploadXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بفتح نسخة عن هذا التحليل." }, { status: 403 });
  }

  try {
    const created = await duplicateCephAnalysis(id, session.username);
    if (!created.ok) return jsonNoStore({ message: created.message }, 409);
    return jsonNoStore({ id: created.id }, 201);
  } catch {
    return NextResponse.json({ message: "تعذّر فتح نسخة التصحيح." }, { status: 500 });
  }
}
