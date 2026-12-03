import { JournalReadIntegrityError, JOURNAL_REVIEW_RESPONSE } from "@/lib/journal-read-integrity";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, fxReport, postRevaluation } from "@/lib/db";
import { FinancialCurrencyIntegrityError, isCurrency } from "@/lib/money";
import { clinicDateString } from "@/lib/schedule";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

function asOfFrom(request: Request): string {
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const raw = new URL(request.url).searchParams.get("asOf");
  return raw && DATE_PATTERN.test(raw) && raw <= today ? raw : today;
}

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["reports.financial.view", "finance.clinic_totals.view"],
    forbiddenMessage: "إعادة تقييم العملات للمدير وحده.",
  });
  if (!guard.ok) return guard.response;

  try {
    return jsonNoStore(await fxReport(asOfFrom(request)));
  } catch (error) {
    if (error instanceof JournalReadIntegrityError) return jsonNoStore(JOURNAL_REVIEW_RESPONSE, 409);
    if (error instanceof FinancialCurrencyIntegrityError) {
      return jsonNoStore(
        { message: "في المستندات دفعةٌ لا تُحلّ عملة تسويتها — راجع سجل المدفوعات قبل قراءة المراكز." },
        409,
      );
    }
    return jsonNoStore({ message: "تعذّر حساب مراكز العملات." }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "إعادة تقييم العملات للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (!isCurrency(source.currency)) {
    return jsonNoStore({ message: "اختر العملة." }, 400);
  }

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const asOf = typeof source.asOf === "string" && DATE_PATTERN.test(source.asOf) && source.asOf <= today
    ? source.asOf : today;

  try {
    const { reason } = await postRevaluation({
      currency: source.currency, asOf, createdBy: session.username,
    });
    if (reason === "locked") {
      return jsonNoStore(
        { message: "الفترة مقفلة. لا يُرحَّل فيها قيد." }, 409,
      );
    }
    /* (TD-REG-028) الدفاتر بعملاتها الأصلية: لا فرق سعرٍ يُقيَّد داخلها — قرارٌ موثَّق لا حذفٌ صامت.
       (docs/MULTI_CURRENCY_LEDGER_DESIGN.md §7) الترجمة معروضة للعلم في GET. */
    return jsonNoStore(
      {
        message: "الدفاتر بعملاتها الأصلية — لا يُرحَّل قيد إعادة تقييم. قيمة ما نملكه من كل عملة بسعر اليوم معروضةٌ للعلم في هذه الشاشة.",
        reason: "native_ledger",
      },
      409,
    );
  } catch {
    return jsonNoStore({ message: "تعذّر معالجة طلب إعادة التقييم." }, 500);
  }
}
