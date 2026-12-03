import { NextResponse } from "next/server";
import { listPendingOrthoDecisions } from "@/lib/db";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/** (Slice 51) شدّات خارج العقد بانتظار قرار فوترة — بالصلاحيات الحية ونطاق المرضى. */
export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "finance.invoices.create"],
    forbiddenMessage: "قرارات فوترة الشدّات تتطلب صلاحية التقويم أو الفوترة.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  if (!actor.isOwner && actor.patientScope === "none") {
    return NextResponse.json({ pending: [] }, { headers: NO_STORE_HEADERS });
  }
  const doctorPartyId =
    !actor.isOwner && actor.patientScope === "own"
      ? (actor.clinicianPartyId ?? (typeof session.partyId === "number" ? session.partyId : -1))
      : null;
  try {
    return NextResponse.json({ pending: await listPendingOrthoDecisions({ doctorPartyId }) }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الشدّات المعلّقة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
