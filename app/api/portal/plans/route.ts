import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, listPatientPlans } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { requirePortalSession } from "@/lib/portalSession";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requirePortalSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const plans = await listPatientPlans(session.patientId, today);
    return NextResponse.json({
      plans: plans.slice(0, 12).map((plan) => ({
        id: plan.id,
        title: plan.title,
        totalMinor: plan.totalMinor,
        baseCurrency: plan.baseCurrency,
        status: plan.status,
        startDate: plan.startDate,
        note: plan.note,
        versionNumber: plan.versionNumber,
        consentAt: plan.consentAt,
        portalDecision: plan.portalDecision,
        portalDecidedAt: plan.portalDecidedAt,
        portalDecisionNote: plan.portalDecisionNote,
        items: plan.items.map((item) => ({
          id: item.id,
          serviceName: item.serviceName,
          toothCode: item.toothCode,
          surfaces: item.surfaces,
          quantity: item.quantity,
          unitPriceMinor: item.unitPriceMinor,
          totalMinor: item.totalMinor,
          status: item.status,
        })),
      })),
    });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل خطط العلاج." }, { status: 500 });
  }
}
