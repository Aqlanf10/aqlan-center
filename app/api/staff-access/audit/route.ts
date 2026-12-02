import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { listStaffAccessAudit, resolveLiveStaffAccess } from "@/lib/staff-access-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  try {
    const actor = await resolveLiveStaffAccess(session);
    if (
      !actor ||
      (!actor.isOwner && !actor.effective["audit.view"] && !actor.effective["staff.permissions.edit"])
    ) {
      return NextResponse.json({ message: "الاطلاع على سجل تعديلات الصلاحيات غير مصرّح لحسابك." }, { status: 403 });
    }

    const params = new URL(request.url).searchParams;
    const rawUserId = params.get("userId");
    const userId = rawUserId && /^[1-9]\d*$/.test(rawUserId) ? Number(rawUserId) : undefined;
    const rawLimit = params.get("limit");
    const limit = rawLimit && /^[1-9]\d*$/.test(rawLimit) ? Math.min(200, Number(rawLimit)) : 50;

    const entries = await listStaffAccessAudit({ targetUserId: userId, limit });
    return NextResponse.json(
      { entries },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل سجل تعديلات الصلاحيات." }, { status: 500 });
  }
}
