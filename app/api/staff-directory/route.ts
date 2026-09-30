import { NextResponse } from "next/server";
import { activeStaffDirectory } from "@/lib/db";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await requireSession())) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  try {
    return NextResponse.json(await activeStaffDirectory());
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل فريق العمل." }, { status: 500 });
  }
}
