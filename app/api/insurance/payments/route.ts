import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { isCurrency, type Currency } from "@/lib/money";
import {
  InsuranceError,
  listInsurancePayments,
  recordInsurancePayment,
} from "@/lib/insurance-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.clinic_totals.view", "reports.financial.view"],
    forbiddenMessage: "سجل تحصيلات شركات التأمين يتطلب صلاحية التقارير المالية أو إجماليات العيادة.",
  });
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const companyId = url.searchParams.get("companyId") ? Number(url.searchParams.get("companyId")) : undefined;
  const approvalId = url.searchParams.get("approvalId") ? Number(url.searchParams.get("approvalId")) : undefined;
  const invoiceId = url.searchParams.get("invoiceId") ? Number(url.searchParams.get("invoiceId")) : undefined;
  const currencyRaw = url.searchParams.get("currency");

  try {
    const payments = await listInsurancePayments({
      companyId: companyId && Number.isSafeInteger(companyId) && companyId > 0 ? companyId : undefined,
      approvalId: approvalId && Number.isSafeInteger(approvalId) && approvalId > 0 ? approvalId : undefined,
      invoiceId: invoiceId && Number.isSafeInteger(invoiceId) && invoiceId > 0 ? invoiceId : undefined,
      currency: isCurrency(currencyRaw) ? (currencyRaw as Currency) : undefined,
    });
    return NextResponse.json(
      { payments },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تحصيلات شركات التأمين." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    allOf: ["finance.payments.collect"],
    anyOf: ["settings.finance.edit", "finance.clinic_totals.view"],
    forbiddenMessage: "تحصيل ومطابقة دفعات شركات التأمين يتطلب صلاحية التحصيل والإعدادات المالية.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "بيانات دفعة التأمين غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const raw = body as Record<string, unknown>;
    if (!isCurrency(raw.currency)) {
      return NextResponse.json({ message: "عملة الدفعة غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const kind = raw.kind === "refund" ? "refund" : "payment";
    const method = raw.method === "cash" ? "cash" : "transfer";
    const headerKey = request.headers.get("idempotency-key")?.trim() || null;
    const bodyKey = typeof raw.idempotencyKey === "string" && raw.idempotencyKey.trim() ? raw.idempotencyKey.trim() : null;

    const result = await recordInsurancePayment({
      approvalId: Number(raw.approvalId),
      kind,
      reversalOfId: raw.reversalOfId !== undefined && raw.reversalOfId !== null && raw.reversalOfId !== "" ? Number(raw.reversalOfId) : null,
      amountMinor: Number(raw.amountMinor),
      currency: raw.currency,
      method,
      paymentDate: typeof raw.paymentDate === "string" ? raw.paymentDate : "",
      referenceNumber: typeof raw.referenceNumber === "string" ? raw.referenceNumber : null,
      note: typeof raw.note === "string" ? raw.note : null,
      idempotencyKey: headerKey ?? bodyKey,
      recordedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      {
        payment: result.payment,
        approval: result.approval,
        replayed: result.replayed,
      },
      { status: result.replayed ? 200 : 201, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json({ message: "تعذّر تسجيل دفعة شركة التأمين." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
