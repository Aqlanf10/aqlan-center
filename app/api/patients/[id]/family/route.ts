import { NextResponse } from "next/server";
import { familyIdOfPatient } from "@/lib/db";
import { idOf, json } from "@/lib/case-route";
import { buildFamilyView } from "@/lib/family-view";
import { canAccessPatient } from "@/lib/patient-access";
import { hasAnyLiveCap, NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (PAT-4) عائلة المريض للوحة «العائلة» في ملفه — بوصول صاحب الجلسة إلى ملف المريض نفسه، والأفراد
 * والأرصدة بحسب `buildFamilyView`. `family: null` = بلا عائلة.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["patients.view", "clinical.record.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على عائلة هذا المريض.",
  });
  if (!gate.ok) return gate.response;
  const { session, actor } = gate;
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم المريض غير صالح.", 400);
  if (!(await canAccessPatient(session, patientId).catch(() => false))) {
    return json("غير مصرّح لك بملف هذا المريض.", 403);
  }
  try {
    const familyId = await familyIdOfPatient(patientId);
    if (familyId === undefined) return json("لا يوجد مريض بهذا الرقم.", 404);
    const canEdit = hasAnyLiveCap(actor, ["patients.edit"]);
    if (familyId === null) return NextResponse.json({ family: null, canEdit }, { headers: NO_STORE_HEADERS });
    const result = await buildFamilyView(session, familyId);
    if (!result.ok) return NextResponse.json({ family: null, canEdit }, { headers: NO_STORE_HEADERS });
    return NextResponse.json({ family: result.view, canEdit }, { headers: NO_STORE_HEADERS });
  } catch {
    return json("فشل تحميل عائلة المريض.", 500);
  }
}
