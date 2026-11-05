import { NextResponse } from "next/server";
import { clonePlanVersion } from "@/lib/db";
import { canHandleMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  if (!canHandleMoney(session.role)) {
    return NextResponse.json({ message: "إصدار نسخة جديدة من الاتفاق للإدارة والاستقبال." }, { status: 403 });
  }
  const { id } = await context.params;
  const planId = Number(id);
  if (!Number.isInteger(planId) || planId <= 0) {
    return NextResponse.json({ message: "رقم الخطة غير صالح." }, { status: 400 });
  }
  try {
    const result = await clonePlanVersion({ planId, actor: session.username });
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 409 });
    return NextResponse.json(result, { status: 201 });
  } catch {
    return NextResponse.json({ message: "تعذّر إنشاء الإصدار الجديد." }, { status: 500 });
  }
}
