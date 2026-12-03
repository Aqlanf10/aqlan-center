import { NextResponse } from "next/server";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { getHrReportSummary } from "@/lib/hr-payroll";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: "تقارير الموارد البشرية للمدير وحده.",
  });
  if (!guard.ok) return guard.response;

  try {
    const report = await getHrReportSummary();
    return NextResponse.json(report, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Failed to generate HR reports:", error);
    return NextResponse.json({ message: "تعذّر استخراج تقارير الموارد البشرية." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
