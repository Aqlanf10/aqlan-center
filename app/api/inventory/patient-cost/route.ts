import { NextResponse } from "next/server";
import { findUserByUsername, issuedCostForPatient } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { canDoctorViewCostPrices } from "@/lib/doctor-permissions";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["inventory.view", "clinical.record.view", "patients.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على استهلاك المواد للمريض.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const patientId = Number(new URL(request.url).searchParams.get("patientId"));
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول لهذا الملف." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  // Money Visibility Rule 6615124926: cost values require explicit live `inventory.value.view`
  // (plus legacy doctor cost-price flag check for zero-drift).
  let canSeeCost = actor.isOwner || actor.effective["inventory.value.view"] === true;
  if (canSeeCost && session.role === "doctor" && !actor.isOwner) {
    const user = await findUserByUsername(session.username).catch(() => null);
    if (!canDoctorViewCostPrices(user?.permissions, session.role)) canSeeCost = false;
  }

  try {
    const result = await issuedCostForPatient(patientId);
    if (!canSeeCost) {
      return NextResponse.json(
        {
          issuedCount: result.issuedCount,
          firstIssuedAt: result.firstIssuedAt,
          materialCostMinor: null,
          costHidden: true,
        },
        { headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(result, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حساب تكلفة المواد." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
