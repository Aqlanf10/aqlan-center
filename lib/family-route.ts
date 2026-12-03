import { NextResponse } from "next/server";
import type { FamilyWriteFailure, PatientFamilyRecord } from "@/lib/db";
import { familyViewOf } from "@/lib/family-view";
import { json } from "@/lib/case-route";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

/**
 * (PAT-4 / Slice 72) حارس مسارات العائلات: الكتابة تتطلب صلاحية `patients.edit` الحيّة (أو المالك)،
 * وكل رفضٍ برسالة عربية بلا تفاصيل داخلية مع `Cache-Control: private, no-store`.
 */
type Session = NonNullable<Awaited<ReturnType<typeof requireSession>>>;

export async function familyWriter(): Promise<{ ok: true; session: Session } | { ok: false; response: NextResponse }> {
  const session = await requireSession();
  if (!session) return { ok: false, response: json("انتهت الجلسة. سجّل الدخول من جديد.", 401) };
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  const allowed = Boolean(liveAccess && liveAccess.isActive && (liveAccess.isOwner || liveAccess.effective["patients.edit"]));
  if (!allowed) {
    return { ok: false, response: json("ربط العائلات وضامنها يتطلب صلاحية تعديل ملفات المرضى.", 403) };
  }
  return { ok: true, session };
}

const FAILURES: Record<FamilyWriteFailure, [string, number]> = {
  family_not_found: ["لا توجد عائلة بهذا الرقم.", 404],
  patient_not_found: ["لا يوجد مريض بهذا الرقم.", 404],
  guarantor_not_found: ["المريض الضامن غير موجود.", 404],
  already_in_family: ["هذا المريض مربوطٌ بعائلةٍ أخرى — افكك ربطه منها أولًا.", 409],
  not_member: ["هذا المريض ليس من أفراد هذه العائلة.", 404],
};

export function familyFailure(reason: FamilyWriteFailure): NextResponse {
  const [message, status] = FAILURES[reason];
  return NextResponse.json({ message }, { status, headers: NO_STORE_HEADERS });
}

/** بعد الكتابة: العائلة كما يراها الكاتب وفق صلاحياته الحيّة مع منع التخزين المؤقت. */
export async function familyResponse(session: Session, record: PatientFamilyRecord, status = 200): Promise<NextResponse> {
  const view = await familyViewOf(session, record);
  if (!view.ok) return NextResponse.json({ message: "تعذّر عرض العائلة." }, { status: 500, headers: NO_STORE_HEADERS });
  return NextResponse.json(view.view, { status, headers: NO_STORE_HEADERS });
}
