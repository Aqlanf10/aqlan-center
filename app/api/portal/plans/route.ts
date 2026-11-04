import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, listPatientPlans } from "@/lib/db";
import { planAgreementRevision, portalPlanView } from "@/lib/portalPlan";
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
        ...portalPlanView(plan),
        revision: planAgreementRevision(plan),
      })),
    });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل خطط العلاج." }, { status: 500 });
  }
}
