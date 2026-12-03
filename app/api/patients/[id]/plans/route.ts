import { NextResponse } from "next/server";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import {
  CLINIC_TIME_ZONE,
  listPatientPlans,
  listPatientPlannedVisits,
} from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { canAccessPatient, canViewPatientMoney } from "@/lib/patient-access";
import { withoutPlanPayments } from "@/lib/plan-payment-projection";
import { projectPlannedVisitRebooking } from "@/lib/planned-visit-projection";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.plans.view", "finance.invoices.view", "finance.patient_balance.view"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على خطط العلاج.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const patientId = await idFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم ملف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  if (session.role === "reception" && !actor.isOwner && !actor.effective["clinical.plans.view"]) {
    return NextResponse.json(
      { message: "استخدم الاتفاقات المالية في حساب المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  if (!(await canAccessPatient(session, patientId, session.role === "doctor" ? "canViewPlans" : undefined))) {
    return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على خطط هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const base = CLINIC_BASE_CURRENCY;
    // Slice 94a / Money Visibility Rule 6615124926: financial amounts require explicit live financial capability,
    // never legacy role labels or `workflow.doctor_financial_view` alone.
    const hasLiveFinancialCap =
      actor.isOwner ||
      actor.effective["finance.patient_balance.view"] === true ||
      actor.effective["finance.invoices.view"] === true;
    const maySeeFinancial = hasLiveFinancialCap && (await canViewPatientMoney(session, patientId));

    const [plans, plannedVisits] = await Promise.all([
      listPatientPlans(patientId, today),
      listPatientPlannedVisits(patientId),
    ]);

    const visiblePlans = maySeeFinancial
      ? plans
      : plans.map((plan) => withoutPlanPayments(plan));

    return NextResponse.json(
      {
        plans: visiblePlans,
        plannedVisits: plannedVisits.map((visit) => projectPlannedVisitRebooking(visit, session)),
        today,
        baseCurrency: base === "SAR" || base === "USD" || base === "YER" ? base : "YER",
        canSeeFinancial: maySeeFinancial,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل خطط المريض." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
