import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/canonical-patient-http";
import { canonicalInsuranceReceivablesGet } from "@/lib/canonical-insurance";
import { readInsuranceReceivablesStatement } from "@/lib/insurance-db";
import { isCurrency, type Currency } from "@/lib/money";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const canonical = await canonicalInsuranceReceivablesGet(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (session.role !== "admin" && session.role !== "accountant") {
    return NextResponse.json(
      { message: "كشف ذمم شركات التأمين للإدارة والمحاسبة." },
      { status: 403, headers: NO_STORE },
    );
  }

  const url = new URL(request.url);
  const companyId = url.searchParams.get("companyId") ? Number(url.searchParams.get("companyId")) : undefined;
  const currencyRaw = url.searchParams.get("currency");

  try {
    const report = await readInsuranceReceivablesStatement({
      companyId: companyId && Number.isSafeInteger(companyId) && companyId > 0 ? companyId : undefined,
      currency: isCurrency(currencyRaw) ? (currencyRaw as Currency) : undefined,
    });
    return NextResponse.json(report, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل كشف ذمم شركات التأمين." }, { status: 500, headers: NO_STORE });
  }
}
