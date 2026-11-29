import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername } from "@/lib/db";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "غير مسجل الدخول." }, { status: 401 });
  }

  const [user, liveAccess] = await Promise.all([
    findUserByUsername(session.username).catch(() => null),
    resolveLiveStaffAccess(session).catch(() => null),
  ]);

  return NextResponse.json({
    username: session.username,
    displayName: user?.displayName ?? session.username,
    role: session.role,
    id: user?.id,
    isOwner: liveAccess?.isOwner ?? false,
    specialty: user?.specialty,
    branch: user?.branch,
    doctorPartyId: user?.partyId ?? null,
    permissions: user?.permissions,
    commissionConfig: user?.commissionConfig,
    capabilities: liveAccess?.effective ?? null,
    patientScope: liveAccess?.patientScope ?? null,
    appointmentScope: liveAccess?.appointmentScope ?? null,
    clinicianPartyId: liveAccess?.clinicianPartyId ?? null,
    clinicianLinkState: liveAccess?.clinicianLinkState ?? null,
    authorizationFingerprint: liveAccess?.authorizationFingerprint ?? null,
  });
}
