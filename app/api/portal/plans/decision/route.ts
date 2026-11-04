import { NextResponse } from "next/server";
import { recordPortalPlanDecision } from "@/lib/db";
import { requirePortalSession } from "@/lib/portalSession";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await requirePortalSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const planId = Number(source.planId);
  const decision = source.decision;
  if (!Number.isInteger(planId) || planId <= 0) {
    return NextResponse.json({ message: "رقم الخطة غير صالح." }, { status: 400 });
  }
  if (decision !== "accepted" && decision !== "declined") {
    return NextResponse.json({ message: "اختر قبول الخطة أو رفضها." }, { status: 400 });
  }
  const expectedRevision = typeof source.revision === "string" ? source.revision : "";
  if (!/^[a-f0-9]{64}$/.test(expectedRevision)) {
    return NextResponse.json({ message: "حدّث الصفحة وراجع الخطة قبل تسجيل قرارك." }, { status: 400 });
  }
  const signer = typeof source.signer === "string" ? source.signer.trim() : "";
  if (decision === "accepted" && (signer.length < 2 || signer.length > 120)) {
    return NextResponse.json({ message: "اكتب اسمك الكامل لتأكيد الموافقة." }, { status: 400 });
  }
  const reason = typeof source.note === "string" ? source.note.trim().slice(0, 240) : "";
  const note = decision === "accepted"
    ? `موافقة إلكترونية عبر بوابة المريض · الاسم الموقّع: ${signer}${reason ? ` · ${reason}` : ""}`
    : `رفض عبر بوابة المريض${reason ? ` · السبب: ${reason}` : ""}`;

  try {
    const result = await recordPortalPlanDecision({
      planId,
      patientId: session.patientId,
      decision,
      note,
      expectedRevision,
    });
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 409 });
    return NextResponse.json({ ok: true, decision });
  } catch {
    return NextResponse.json({ message: "تعذّر تسجيل قرارك. أعد المحاولة." }, { status: 500 });
  }
}
