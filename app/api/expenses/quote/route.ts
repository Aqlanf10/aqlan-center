import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getSettings, ratesFromSettings, recordExpense } from "@/lib/db";
import { parseExpenseRequest, refusalStatus } from "@/lib/expense-request";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { isAdmin } from "@/lib/roles";
import { refusalMessage } from "@/lib/supplier-payments";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    allOf: ["finance.expenses.create"],
    forbiddenMessage: "معاينة وتسجيل سندات الصرف تتطلب صلاحية تسجيل المصروفات.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  if (session.role === "reception") {
    return NextResponse.json(
      { message: "المصروفات غير متاحة للاستقبال." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const settingsRates = ratesFromSettings(await getSettings());
  const parsed = parseExpenseRequest((body ?? {}) as Record<string, unknown>, settingsRates, isAdmin(session.role));
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: parsed.status, headers: NO_STORE_HEADERS });
  const value = parsed.value;
  try {
    const { reason, quote } = await recordExpense({
      category: value.category, partyId: value.partyId, payeeText: value.payeeText,
      amountMinor: value.amountMinor, currency: value.currency, baseCurrency: CLINIC_BASE_CURRENCY,
      exchangeRate: value.exchangeRate, payableId: value.payableId, note: value.note,
      createdBy: session.username, rates: settingsRates,
      payableExchangeRate: value.payableExchangeRate,
      rateOverrideReason: value.rateOverrideReason,
      prepaymentReason: value.prepaymentReason,
      quoteOnly: true,
    });
    return NextResponse.json(
      {
        ok: reason === null,
        code: reason,
        message: reason ? refusalMessage(reason, quote) : null,
        status: reason ? refusalStatus(reason) : 200,
        quote,
        settingsRates,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر حساب المعاينة. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
