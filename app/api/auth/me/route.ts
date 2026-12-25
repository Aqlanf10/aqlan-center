import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername } from "@/lib/db";
import { probeCanonicalStaffSession, selectRequestStaffEnvelope } from "@/lib/staff-session-admission";

export const dynamic = "force-dynamic";

export async function GET() {
  /* الجلسة الموحّدة المختارة تُقبل بإثبات القاعدة الحالي وحده — ولا تسقط إلى المسار
     القديم أبدًا. الإسقاط للعرض والقائمة فقط؛ كل عملية تُقبل بقدرتها في مسارها. */
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "canonical" || selected.kind === "denied") {
    const probe = selected.kind === "canonical" ? await probeCanonicalStaffSession(selected.handle) : {kind:"invalid" as const};
    if (probe.kind === "unavailable") {
      return NextResponse.json({message:"تعذّر التحقق من الجلسة مؤقتًا."}, {status:503,headers:{"Cache-Control":"private, no-store"}});
    }
    if (probe.kind === "invalid") {
      return NextResponse.json({ message: "غير مسجل الدخول." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
    }
    const view = probe.view;
    return NextResponse.json({
      canonical: true,
      id: view.userId,
      username: view.username,
      displayName: view.displayName,
      role: view.roleLabel,
      isOwner: view.isOwner,
      capabilities: view.capabilities,
      patientScope: view.patientScope,
      appointmentScope: view.appointmentScope,
      doctorPartyId: view.clinicianPartyId,
    }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "غير مسجل الدخول." }, { status: 401 });
  }

  const user = await findUserByUsername(session.username).catch(() => null);
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);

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
