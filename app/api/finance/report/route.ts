import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, financeSummary, findUserByUsername } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { financeReportAccess, projectFinanceSummary } from "@/lib/finance-report-visibility";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const liveAccess = await resolveLiveStaffAccess(session);
  const hasLiveRevenue = Boolean(
    liveAccess?.isActive &&
      (liveAccess.isOwner ||
        liveAccess.effective["finance.clinic_totals.view"] ||
        liveAccess.effective["reports.financial.view"]),
  );
  if (!hasLiveRevenue) {
    return NextResponse.json(
      { message: "لا تملك صلاحية عرض إيرادات المركز العامة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const user = session.role === "doctor"
    ? await findUserByUsername(session.username).catch(() => null)
    : null;
  const access = financeReportAccess(session.role, user?.permissions, session.financeAccess);
  if (!access.revenue && !liveAccess?.isOwner) {
    return NextResponse.json(
      { message: "لا تملك صلاحية عرض إيرادات المركز العامة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const params = new URL(request.url).searchParams;
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const from = DATE_PATTERN.test(params.get("from") ?? "") ? params.get("from")! : today;
  const to = DATE_PATTERN.test(params.get("to") ?? "") ? params.get("to")! : today;
  // مدى مقلوب يعطي تقريرًا فارغًا يبدو كيوم بلا دخل — يُصحَّح لا يُقبل.
  const [start, end] = from <= to ? [from, to] : [to, from];

  try {
    return NextResponse.json(projectFinanceSummary(await financeSummary(start, end), access), {
      headers: NO_STORE_HEADERS,
    });
  } catch {
    return NextResponse.json(
      { message: "تعذّر تحميل التقرير." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
