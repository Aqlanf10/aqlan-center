import { NextResponse } from "next/server";
import { decideOrthoAdjustmentBilling, getPool, getSettings } from "@/lib/db";
import { isOutsideContractDecision } from "@/lib/billing-classification";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { canAccessPatient } from "@/lib/patient-access";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (Slices 52 & 86 — Owner Decision 6629149113) قرار فوترة شدّة خارج العقد بعد التوقيع.
 * - «بلا رسوم» (no_charge): للمالك الموثّق وحده، أو لطبيب الحالة المسؤول الذي يملك
 *   صلاحية تعديل التقويم (clinical.ortho.edit) ONLY إذا فعّل المالك الإعداد
 *   `ortho.case_doctor_no_charge` (مغلق افتراضيًا). صلاحيات الفوترة والاتفاقات لا تكفي.
 * - «فوتِرت» (billed): يتطلب صلاحية إصدار الفواتير (finance.invoices.create) ونطاق المريض.
 * - خارج نطاق المريض يُجاب بـ 404 مطابق للمفقود.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const adjustmentId = Number((await context.params).id);
  if (!Number.isInteger(adjustmentId) || adjustmentId <= 0) {
    return NextResponse.json({ message: "رقم الشدّة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (!isOutsideContractDecision(source.decision)) {
    return NextResponse.json(
      { message: "القرار: «فوتِرت» أو «بلا رسوم»." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const liveAccess = await resolveLiveStaffAccess(session);
    if (!liveAccess || !liveAccess.isActive) {
      return NextResponse.json(
        { message: "انتهت الجلسة. سجّل الدخول من جديد." },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }

    const { rows: [owner] } = await getPool().query<{
      patient_id: number;
      responsible_doctor_id: number | null;
    }>(
      `SELECT c.patient_id, c.responsible_doctor_id
         FROM ortho_adjustments a
         JOIN ortho_cases c ON c.id = a.case_id
        WHERE a.id = $1`,
      [adjustmentId],
    );
    if (!owner) {
      return NextResponse.json({ message: "الشدّة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const isResponsibleDoctor =
      typeof liveAccess.partyId === "number" && owner.responsible_doctor_id === liveAccess.partyId;

    if (liveAccess.patientScope === "none" && !liveAccess.isOwner) {
      return NextResponse.json({ message: "الشدّة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (
      !liveAccess.isOwner &&
      liveAccess.patientScope !== "all" &&
      !isResponsibleDoctor &&
      !(await canAccessPatient(session, owner.patient_id))
    ) {
      // Out-of-scope returns uniform 404 identical to missing record.
      return NextResponse.json({ message: "الشدّة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    let decisionBasis: "owner" | "responsible_case_doctor_policy" | "invoice_authority" = "invoice_authority";

    if (source.decision === "no_charge") {
      if (liveAccess.isOwner) {
        decisionBasis = "owner";
      } else {
        const settings = await getSettings();
        const policyEnabled = settings["ortho.case_doctor_no_charge"] === "true";
        const canResponsibleDoctorDecide =
          policyEnabled &&
          isResponsibleDoctor &&
          liveAccess.effective["clinical.ortho.edit"] === true;

        if (!canResponsibleDoctorDecide) {
          return NextResponse.json(
            {
              code: "no_charge_forbidden",
              message: policyEnabled
                ? "قرار «بلا رسوم» محصور بالمالك الموثّق أو بطبيب الحالة المسؤول الذي يملك صلاحية تعديل التقويم."
                : "قرار «بلا رسوم» محجوز للمالك الموثّق وحده (الإعداد ortho.case_doctor_no_charge مغلق).",
            },
            { status: 403, headers: NO_STORE_HEADERS },
          );
        }
        decisionBasis = "responsible_case_doctor_policy";
      }
      const cleanReason = typeof source.reason === "string" ? source.reason.trim() : "";
      if (cleanReason.length < 3 || cleanReason.length > 300) {
        return NextResponse.json(
          { message: "اكتب سبب «بلا رسوم» للشدّة (من ٣ أحرف إلى ٣٠٠)." },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
    } else {
      // "billed" requires live finance.invoices.create (or Verified Owner)
      if (!liveAccess.isOwner && !liveAccess.effective["finance.invoices.create"]) {
        return NextResponse.json(
          { message: "ربط الشدّة بفاتورتها يتطلب صلاحية إصدار الفواتير." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
    }

    const result = await decideOrthoAdjustmentBilling({
      adjustmentId,
      decision: source.decision,
      reason: typeof source.reason === "string" ? source.reason : null,
      invoiceNumber: typeof source.invoiceNumber === "string" ? source.invoiceNumber : null,
      actor: liveAccess.username,
      actorRole: liveAccess.role,
    });
    if (!result.ok) {
      return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      { ...result, decisionMaker: liveAccess.username, decisionBasis },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ قرار الشدّة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
