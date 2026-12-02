import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  listAllStaffAccessSnapshots,
  resolveLiveStaffAccess,
} from "@/lib/staff-access-server";

export const dynamic = "force-dynamic";

const unauthorized = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const forbidden = () =>
  NextResponse.json({ message: "عرض صلاحيات الطاقم غير مصرّح لحسابك." }, { status: 403 });

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();

  try {
    const actor = await resolveLiveStaffAccess(session);
    if (!actor || (!actor.isOwner && !actor.effective["staff.view"])) {
      return forbidden();
    }

    const staff = await listAllStaffAccessSnapshots();
    return NextResponse.json(
      { actor, staff },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل صلاحيات الطاقم." }, { status: 500 });
  }
}
