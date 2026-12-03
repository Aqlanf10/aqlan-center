import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { buildStaffCutoverReadinessReport } from "@/lib/staff-cutover-readiness";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * GET /api/staff-access/readiness
 * Owner-only live governance & M0-M5 cutover readiness posture.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const actor = await resolveLiveStaffAccess(session);
  if (!actor || !actor.isActive) {
    return NextResponse.json(
      { message: "انتهت الجلسة أو أُبطلت." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!actor.isOwner && !actor.effective["audit.view"]) {
    return NextResponse.json(
      { message: "لوحة جاهزية الحوكمة والتحويل متاحة للمالك أو لحامل صلاحية سجل التدقيق." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(buildStaffCutoverReadinessReport(), { headers: NO_STORE_HEADERS });
}
