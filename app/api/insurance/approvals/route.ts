import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { isCurrency, type Currency } from "@/lib/money";
import {
  InsuranceError,
  listInsuranceApprovals,
  recordInsuranceApproval,
} from "@/lib/insurance-db";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: [
      "finance.invoices.view",
      "finance.patient_balance.view",
      "finance.clinic_totals.view",
      "reports.financial.view",
    ],
    forbiddenMessage: "هذا القسم خارج صلاحياتك.",
  });
  if (!guard.ok) return guard.response;
  const { actor } = guard;
  const url = new URL(request.url);
  const patientIdRaw = url.searchParams.get("patientId");
  const invoiceIdRaw = url.searchParams.get("invoiceId");
  const companyIdRaw = url.searchParams.get("companyId");
  const currencyRaw = url.searchParams.get("currency");
  const statusRaw = url.searchParams.get("status");

  const patientId = patientIdRaw ? Number(patientIdRaw) : undefined;
  const invoiceId = invoiceIdRaw ? Number(invoiceIdRaw) : undefined;
  const companyId = companyIdRaw ? Number(companyIdRaw) : undefined;

  const canViewClinicWide = hasAnyLiveCap(actor, ["finance.clinic_totals.view", "reports.financial.view"]);
  // Callers without clinic-wide financial access remain scoped to a specific patient.
  if (!canViewClinicWide && (!patientId || !Number.isSafeInteger(patientId) || patientId <= 0)) {
    return NextResponse.json(
      { message: "الاستقبال يطّلع على موافقات المريض داخل ملفه فقط؛ كشف الشركات العام للإدارة والمحاسبة." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const approvals = await listInsuranceApprovals({
      patientId: patientId && Number.isSafeInteger(patientId) && patientId > 0 ? patientId : undefined,
      invoiceId: invoiceId && Number.isSafeInteger(invoiceId) && invoiceId > 0 ? invoiceId : undefined,
      companyId:
        canViewClinicWide && companyId && Number.isSafeInteger(companyId) && companyId > 0
          ? companyId
          : undefined,
      currency: isCurrency(currencyRaw) ? (currencyRaw as Currency) : undefined,
      status: statusRaw === "active" || statusRaw === "voided" ? statusRaw : "all",
    });
    return NextResponse.json(
      { approvals },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل موافقات التأمين." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.invoices.create", "settings.finance.edit"],
    forbiddenMessage: "تسجيل موافقة التأمين يتطلب صلاحية إنشاء الفواتير أو الإعدادات المالية.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "بيانات موافقة التأمين غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const raw = body as Record<string, unknown>;
    if (!isCurrency(raw.currency)) {
      return NextResponse.json({ message: "اختر عملة موافقة التأمين (YER/SAR/USD)." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const headerKey = request.headers.get("idempotency-key")?.trim() || null;
    const bodyKey = typeof raw.idempotencyKey === "string" && raw.idempotencyKey.trim() ? raw.idempotencyKey.trim() : null;
    const result = await recordInsuranceApproval({
      insuranceCompanyId: Number(raw.insuranceCompanyId),
      invoiceId: Number(raw.invoiceId),
      planId: raw.planId !== undefined && raw.planId !== null && raw.planId !== "" ? Number(raw.planId) : null,
      approvalNumber: typeof raw.approvalNumber === "string" ? raw.approvalNumber : "",
      approvalDate: typeof raw.approvalDate === "string" ? raw.approvalDate : "",
      approvedMinor: Number(raw.approvedMinor),
      currency: raw.currency,
      note: typeof raw.note === "string" ? raw.note : null,
      idempotencyKey: headerKey ?? bodyKey,
      recordedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      {
        approval: result.approval,
        replayed: result.replayed,
        creditBalanceAlert: result.creditBalanceAlert,
      },
      { status: result.replayed ? 200 : 201, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        {
          status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : error.code === "forbidden" ? 403 : 400,
          headers: NO_STORE_HEADERS,
        },
      );
    }
    return NextResponse.json({ message: "تعذّر تسجيل موافقة التأمين." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
