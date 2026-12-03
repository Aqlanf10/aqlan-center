import { NextResponse } from "next/server";
import { patientDebtReport } from "@/lib/db";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { canAccessPatient } from "@/lib/patient-access";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const liveAccess = await resolveLiveStaffAccess(session);
  if (
    !liveAccess ||
    !liveAccess.isActive ||
    (!liveAccess.isOwner && !liveAccess.effective["finance.patient_balance.view"])
  ) {
    return NextResponse.json(
      { message: "قائمة المديونية تتطلب صلاحية عرض كشف حساب المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const allRows = await patientDebtReport();
    let rows = allRows;
    if (!liveAccess.isOwner) {
      if (liveAccess.patientScope === "none") {
        rows = [];
      } else if (liveAccess.patientScope === "own") {
        const permitted: typeof allRows = [];
        for (const row of allRows) {
          if (await canAccessPatient(session, row.patientId)) {
            permitted.push(row);
          }
        }
        rows = permitted;
      }
    }
    // (TD-05) الأساس دستوري من الكود.
    return NextResponse.json(
      { rows, baseCurrency: CLINIC_BASE_CURRENCY },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { message: "تعذّر تحميل المديونية." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
