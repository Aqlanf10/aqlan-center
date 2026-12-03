import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { readInvoiceRevision, reviseInvoice } from "@/lib/invoice-revision-db";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { GovernanceError, NO_STORE_HEADERS, governanceErrorResponse } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

function failure(error: unknown) {
  const bounded = bodyErrorResponse(error);
  if (bounded) return bounded;
  if (error instanceof GovernanceError) {
    return governanceErrorResponse(error);
  }
  if (error instanceof DebtRepaymentError) {
    const status =
      error.code === "unauthorized"
        ? 403
        : error.code === "missing"
          ? 404
          : error.code === "invalid"
            ? 400
            : 409;
    return NextResponse.json({ message: error.message, code: error.code }, { status, headers: NO_STORE_HEADERS });
  }
  return NextResponse.json(
    { message: "تعذّر تأكيد التصحيح. أعد الطلب نفسه للتحقق من النتيجة." },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

/**
 * Slice 93c: Enforces authenticated session (401) + live `finance.invoices.edit` capability
 * (not raw role label alone). Legacy price-ceiling behavior remains unchanged pending Owner
 * decision on whether invoice correction should be bound by discount/price-increase limits.
 */
async function authorizeCorrector(context: Context) {
  const session = await requireSession();
  if (!session) {
    throw new GovernanceError(401, "unauthenticated", "انتهت الجلسة. سجّل الدخول من جديد.");
  }
  const liveAccess = await resolveLiveStaffAccess(session);
  const canCorrect = Boolean(
    liveAccess?.isActive &&
      (liveAccess.isOwner || (session.role === "admin" && liveAccess.effective["finance.invoices.edit"])),
  );
  if (!canCorrect) {
    throw new DebtRepaymentError("unauthorized", "تصحيح الفاتورة يتطلب صلاحية تعديل وتصحيح الفواتير.");
  }
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new DebtRepaymentError("invalid", "رقم الفاتورة غير صالح.");
  }
  return { id, session };
}

export async function GET(_request: Request, context: Context) {
  try {
    const { id, session } = await authorizeCorrector(context);
    return NextResponse.json(await readInvoiceRevision(id, session), { headers: NO_STORE_HEADERS });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { id, session } = await authorizeCorrector(context);
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new DebtRepaymentError("invalid", "طلب التصحيح غير صالح.");
    }
    const result = await reviseInvoice(id, body as Record<string, unknown>, session);
    return NextResponse.json(result, {
      status: result.replayed ? 200 : 201,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    return failure(error);
  }
}
