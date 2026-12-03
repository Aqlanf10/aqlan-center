import { JournalReadIntegrityError, JOURNAL_REVIEW_RESPONSE } from "@/lib/journal-read-integrity";
import { NextResponse } from "next/server";
import { executiveKpis, CLINIC_TIME_ZONE } from "@/lib/db";
import { executiveCsv } from "@/lib/executive";
import { exportFileName } from "@/lib/csv";
import { clinicDateString } from "@/lib/schedule";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * غرفة القيادة — محروسة بالصلاحيات الحيّة (إجماليات العيادة + التقارير المالية).
 */
export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    allOf: ["finance.clinic_totals.view"],
    anyOf: ["reports.financial.view", "settings.view"],
    forbiddenMessage: "غرفة القيادة ومؤشرات الأرباح العامة تتطلب صلاحية إجماليات العيادة والتقارير المالية.",
  });
  if (!guard.ok) return guard.response;
  const { actor } = guard;

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const params = new URL(request.url).searchParams;
  const requestedFrom = params.get("from") ?? "";
  const requestedTo = params.get("to") ?? "";
  const from = DATE_PATTERN.test(requestedFrom) ? requestedFrom : `${today.slice(0, 7)}-01`;
  const to = DATE_PATTERN.test(requestedTo) ? requestedTo : today;

  if (params.get("format") === "csv" && !hasAnyLiveCap(actor, ["reports.export", "finance.export"])) {
    return NextResponse.json(
      { message: "تصدير مؤشرات القيادة يتطلب صلاحية تصدير التقارير أو المالية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const kpis = await executiveKpis(from, to);
    // مركز التقارير الموحّد: التصدير لا يستعلم عن شيء — يُسطّر الكائن نفسه الذي
    // تقرأه الشاشة، فتضارب شاشةٍ مع تقريرٍ مستحيل بالبناء.
    if (params.get("format") === "csv") {
      return new NextResponse("\uFEFF" + executiveCsv(kpis), {
        headers: {
          ...NO_STORE_HEADERS,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${exportFileName("executive", from, to)}"`,
        },
      });
    }
    return NextResponse.json(kpis, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof JournalReadIntegrityError) {
      return NextResponse.json(JOURNAL_REVIEW_RESPONSE, { status: 409, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json({ message: "تعذّر تحميل مؤشرات القيادة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
