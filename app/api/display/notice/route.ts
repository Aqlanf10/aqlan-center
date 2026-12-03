import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getSettings, recordAudit, saveSettings } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (Slice 27) رسالة الاعتذار عن التأخير — محمية بالصلاحيات الحيّة (`visits.edit` أو `settings.operational.edit`).
 */
export async function PATCH(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (
    liveAccess &&
    !liveAccess.isOwner &&
    !liveAccess.effective["settings.operational.edit"] &&
    !liveAccess.effective["visits.edit"]
  ) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تعديل شريط إشعار الصالة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const raw = (body as Record<string, unknown> | null)?.on;
  if (typeof raw !== "boolean") {
    return NextResponse.json({ message: "القيمة المطلوبة: on صحيح أو خطأ." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    await saveSettings({ "display.delay_notice": raw ? "true" : "false" });
    await recordAudit({
      action: "display.delay_notice",
      actor: session.username,
      actorRole: session.role,
      details: { القيمة: raw ? "مفعّلة" : "متوقفة" },
    });
    return NextResponse.json({ ok: true, on: raw }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر الحفظ. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (
    liveAccess &&
    !liveAccess.isOwner &&
    !liveAccess.effective["settings.view"] &&
    !liveAccess.effective["visits.view"]
  ) {
    return NextResponse.json(
      { message: "لا تملك صلاحية الاطلاع على حالة شريط الصالة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  try {
    const settings = await getSettings();
    return NextResponse.json({ on: settings["display.delay_notice"] === "true" }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر التحميل." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
