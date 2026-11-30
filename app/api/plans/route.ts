import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, doctorOwnsPatient, findUserByUsername, listActivePlans, listPatientPlans } from "@/lib/db";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { clinicDateString } from "@/lib/schedule";
import { canHandleMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { isRestrictedRole } from "@/lib/role-routes";
import { canViewPatientMoney } from "@/lib/patient-access";
import { withoutPlanPayments } from "@/lib/plan-payment-projection";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const patientId = Number(new URL(request.url).searchParams.get("patientId"));

  const liveAccess = await resolveLiveStaffAccess(session);
  const financeBalancePlanRead = isRestrictedRole(session.role) && Boolean(liveAccess?.effective["finance.patient_balance.view"]);
  if (!liveAccess || (!liveAccess.effective["clinical.plans.view"] && !financeBalancePlanRead)) {
    return NextResponse.json({ message: "غير مصرّح لك بعرض خطط العلاج." }, { status: 403 });
  }
  if (session.role === "doctor" && !(Number.isInteger(patientId) && patientId > 0)) {
    return NextResponse.json({ message: "حدّد المريض أولًا — القائمة الشاملة للإدارة والاستقبال." }, { status: 403 });
  }
  if (!financeBalancePlanRead && (liveAccess.patientScope === "own" || (session.role === "doctor" && !liveAccess.hasCustomOverrides))) {
    if (Number.isInteger(patientId) && patientId > 0) {
      const doctorPartyId = liveAccess.clinicianPartyId;
      if (doctorPartyId) {
        const owns = await doctorOwnsPatient(doctorPartyId, patientId).catch(() => false);
        if (!owns) {
          return NextResponse.json(
            { message: "غير مصرّح لك بالاطلاع على خطط هذا المريض." },
            { status: 403 },
          );
        }
      } else {
        return NextResponse.json({ message: "خطط العلاج تتطلب ربط الحساب بطبيب نشط." }, { status: 403 });
      }
    } else {
      return NextResponse.json({ message: "حدّد المريض أولًا — القائمة الشاملة للإدارة والاستقبال." }, { status: 403 });
    }
  } else if (!financeBalancePlanRead && liveAccess.patientScope === "none") {
    return NextResponse.json({ message: "غير مصرّح لك بعرض خطط العلاج." }, { status: 403 });
  }

  try {
    const plans = Number.isInteger(patientId) && patientId > 0
      ? await listPatientPlans(patientId, today)
      : await listActivePlans(today);
    const canSeeFinancial = liveAccess.effective["finance.patient_balance.view"]
      ? (session.role === "doctor" ? await canViewPatientMoney(session, patientId) : true)
      : false;
    // Finance and reception roles need receivables and installments, not treatment items,
    // tooth codes, clinical notes or patient consent details.
    const financialOnly = !liveAccess.effective["clinical.record.view"] && isRestrictedRole(session.role);
    const result = financialOnly ? plans.map((plan) => ({
      id: plan.id,
      patientId: plan.patientId,
      patientName: plan.patientName,
      patientPhone: plan.patientPhone,
      title: `خطة مالية #${plan.id}`,
      totalMinor: plan.totalMinor,
      baseCurrency: plan.baseCurrency,
      status: plan.status,
      lastReminderAt: plan.lastReminderAt,
      installments: plan.installments,
      paidMinor: plan.paidMinor,
      progress: plan.progress,
      invoiceFinancial: plan.invoiceFinancial,
      approvedAgreement: plan.approvedAgreement,
      debtSource: plan.debtSource,
      agreementApproved: plan.agreementApproved === true,
    })) : canSeeFinancial ? plans : plans.map((plan) => withoutPlanPayments(plan, true));
    return NextResponse.json(
      { plans: result, today, baseCurrency: CLINIC_BASE_CURRENCY, canSeeFinancial },
      financialOnly ? { headers: { "Cache-Control": "private, no-store" } } : undefined,
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الخطط." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!canHandleMoney(session.role) && session.role !== "doctor") {
    return NextResponse.json({ message: "خطط العلاج للإدارة والاستقبال." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const patientId = Number(source.patientId);
  if (session.role === "doctor") {
    const user = await findUserByUsername(session.username);
    if (user?.permissions?.canEditPlans === false) {
      return NextResponse.json({ message: "غير مصرّح لك بإنشاء أو تعديل خطط العلاج." }, { status: 403 });
    }
    const doctorPartyId = user?.partyId ?? session.partyId;
    if (!doctorPartyId || !Number.isInteger(patientId) || !(await doctorOwnsPatient(doctorPartyId, patientId).catch(() => false))) {
      return NextResponse.json(
        { message: "غير مصرّح لك بإنشاء خطة لهذا المريض." },
        { status: 403 },
      );
    }
  }

  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "اختر المريض أولًا." }, { status: 400 });
  }
  // Every new financial treatment now enters through the canonical invoice or
  // pre-system agreement writer. Keep the former authorization/patient checks
  // above this refusal; a client flag or Referer never re-enables creation.
  // Clinical case-only assessment routes and existing-plan operations remain.
  return NextResponse.json({
    code: "PLAN_CREATION_ENTRY_REQUIRED",
    message: "ابدأ العلاج من الفاتورة أو الاتفاق السابق للنظام في حساب المريض.",
  }, { status: 409 });
}
