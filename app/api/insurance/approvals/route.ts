import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/canonical-patient-http";
import {
  canonicalInsuranceApprovalsGet,
  canonicalInsuranceApprovalsPost,
} from "@/lib/canonical-insurance";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  InsuranceError,
  listInsuranceApprovals,
  recordInsuranceApproval,
} from "@/lib/insurance-db";
import { isCurrency, type Currency } from "@/lib/money";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const READ_ROLES = new Set(["admin", "reception", "cashier", "accountant"]);

export async function GET(request: Request) {
  const canonical = await canonicalInsuranceApprovalsGet(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!READ_ROLES.has(session.role)) {
    return NextResponse.json({ message: "هذا القسم خارج صلاحيات دورك." }, { status: 403, headers: NO_STORE });
  }

  const url = new URL(request.url);
  const patientIdRaw = url.searchParams.get("patientId");
  const invoiceIdRaw = url.searchParams.get("invoiceId");
  const companyIdRaw = url.searchParams.get("companyId");
  const currencyRaw = url.searchParams.get("currency");
  const statusRaw = url.searchParams.get("status");

  const patientId = patientIdRaw ? Number(patientIdRaw) : undefined;
  const invoiceId = invoiceIdRaw ? Number(invoiceIdRaw) : undefined;
  const companyId = companyIdRaw ? Number(companyIdRaw) : undefined;

  const canViewClinicWide = session.role === "admin" || session.role === "accountant";
  if (!canViewClinicWide && (!patientId || !Number.isSafeInteger(patientId) || patientId <= 0)) {
    return NextResponse.json(
      { message: "الاستقبال يطّلع على موافقات المريض داخل ملفه فقط؛ كشف الشركات العام للإدارة والمحاسبة." },
      { status: 403, headers: NO_STORE },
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
    return NextResponse.json({ approvals }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل موافقات التأمين." }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const canonical = await canonicalInsuranceApprovalsPost(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (session.role !== "admin" && session.role !== "reception") {
    return NextResponse.json({ message: "تسجيل موافقات التأمين للإدارة والاستقبال." }, { status: 403, headers: NO_STORE });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "بيانات موافقة التأمين غير صالحة." }, { status: 400, headers: NO_STORE });
    }
    const raw = body as Record<string, unknown>;
    if (!isCurrency(raw.currency)) {
      return NextResponse.json({ message: "اختر عملة موافقة التأمين (YER/SAR/USD)." }, { status: 400, headers: NO_STORE });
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
      { status: result.replayed ? 200 : 201, headers: NO_STORE },
    );
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        {
          status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : error.code === "forbidden" ? 403 : 400,
          headers: NO_STORE,
        },
      );
    }
    return NextResponse.json({ message: "تعذّر تسجيل موافقة التأمين." }, { status: 500, headers: NO_STORE });
  }
}
