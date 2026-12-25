import { canonicalInsuranceReceivablesGet } from "@/lib/canonical-insurance";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveCapability } from "@/lib/staff-access-server";
import { parseInsuranceReceivableFilters } from "@/lib/insurance";
import { readInsuranceReceivablesStatement } from "@/lib/insurance-db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const canonical = await canonicalInsuranceReceivablesGet(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!(await hasLiveCapability(session, "finance.clinic_totals.view"))) {
    return NextResponse.json({ message: "كشف ذمم شركات التأمين ومطابقة تحصيلاتهم يتطلب صلاحية إجماليات العيادة." }, { status: 403 });
  }
  const url = new URL(request.url);
  const filters=parseInsuranceReceivableFilters(url.searchParams);
  if(!filters)return NextResponse.json({message:"مرشحات كشف التأمين غير صالحة."},{status:400,headers:{"Cache-Control":"private, no-store"}});
  try {
    const report = await readInsuranceReceivablesStatement(filters);
    return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل كشف ذمم شركات التأمين." }, { status: 500 });
  }
}
