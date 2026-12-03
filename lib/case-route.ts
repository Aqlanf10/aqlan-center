import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { canAccessPatient } from "@/lib/patient-access";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

/**
 * (CASE-MODEL-1 / Slices 40-41 & 80) حارس مسارات الحالات التخصصية وقائمة المشاكل وترتيب بنود الخطة.
 *
 * يطبّق الصلاحيات الحية من قاعدة البيانات بالإضافة إلى نطاق المريض، ولا يعتمد على مسمى الدور وحده.
 */
type Session = NonNullable<Awaited<ReturnType<typeof requireSession>>>;

export type CaseGuard =
  | { ok: true; session: Session }
  | { ok: false; response: NextResponse };

export const json = (message: string, status: number) =>
  NextResponse.json({ message }, { status, headers: NO_STORE_HEADERS });

export function idOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * `plan`: ما يمسّ بنود الخطة يحترم صلاحيات الخطط الحية (`clinical.plans.view` / `clinical.plans.edit`)
 * بالإضافة إلى نطاق المريض الحالي.
 */
export async function guardPatient(patientId: number, write: boolean, plan?: "view" | "edit"): Promise<CaseGuard> {
  const session = await requireSession();
  if (!session) return { ok: false, response: json("انتهت الجلسة. سجّل الدخول من جديد.", 401) };
  const liveAccess = await resolveLiveStaffAccess(session);
  if (!liveAccess || !liveAccess.isActive) {
    return { ok: false, response: json("انتهت الجلسة أو أُبطلت. سجّل الدخول من جديد.", 401) };
  }
  if (write) {
    const canWriteClinical =
      liveAccess.isOwner ||
      ((session.role === "doctor" || session.role === "admin") &&
        (liveAccess.effective["clinical.record.edit"] || liveAccess.effective["clinical.plans.edit"]));
    if (!canWriteClinical) {
      return {
        ok: false,
        response: json("الحالات التخصصية وقائمة المشاكل يكتبها الطبيب المخوّل — الاستقبال يطّلع عليها فقط.", 403),
      };
    }
  } else {
    const canReadClinical =
      liveAccess.isOwner ||
      liveAccess.effective["clinical.record.view"] ||
      liveAccess.effective["clinical.plans.view"] ||
      liveAccess.effective["patients.view"];
    if (!canReadClinical) {
      return { ok: false, response: json("عرض الحالات التخصصية غير مفعّل لحسابك.", 403) };
    }
  }
  if (!(await canAccessPatient(session, patientId).catch(() => false))) {
    return { ok: false, response: json("غير مصرّح لك بملف هذا المريض.", 403) };
  }
  if (plan === "edit") {
    if (
      (!liveAccess.isOwner && !liveAccess.effective["clinical.plans.edit"]) ||
      !(await canAccessPatient(session, patientId, "canEditPlans").catch(() => false))
    ) {
      return { ok: false, response: json("تعديل خطط العلاج غير مفعّل لحسابك.", 403) };
    }
  } else if (plan === "view") {
    if (
      (!liveAccess.isOwner && !liveAccess.effective["clinical.plans.view"]) ||
      !(await canAccessPatient(session, patientId, "canViewPlans").catch(() => false))
    ) {
      return { ok: false, response: json("عرض خطط العلاج غير مفعّل لحسابك.", 403) };
    }
  }
  return { ok: true, session };
}

/** هل يرى صاحب الجلسة بنود الخطة؟ — للقراءة المجمَّعة: تُحجب البنود وحدها ولا تسقط الصفحة. */
export async function canViewPlanItems(session: Session, patientId: number): Promise<boolean> {
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (!liveAccess || !liveAccess.isActive) return false;
  if (!liveAccess.isOwner && !liveAccess.effective["clinical.plans.view"]) return false;
  return canAccessPatient(session, patientId, "canViewPlans").catch(() => false);
}

export async function readBody(request: Request): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: NextResponse }> {
  try {
    const body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES);
    return { ok: true, body: body && typeof body === "object" ? body : {} };
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    return { ok: false, response: bounded ?? json("طلب غير صالح.", 400) };
  }
}
