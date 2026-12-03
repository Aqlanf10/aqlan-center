import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { InsuranceError, voidInsuranceApproval } from "@/lib/insurance-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit", "finance.invoices.edit"],
    forbiddenMessage: "إلغاء موافقة التأمين يتطلب صلاحية تعديل الفواتير أو الإعدادات المالية.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const approvalId = Number((await context.params).id);
  if (!Number.isSafeInteger(approvalId) || approvalId <= 0) {
    return NextResponse.json({ message: "معرّف موافقة التأمين غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "سبب الإلغاء مطلوب." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const raw = body as Record<string, unknown>;
    const approval = await voidInsuranceApproval({
      approvalId,
      reason: typeof raw.reason === "string" ? raw.reason : "",
      voidedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ approval }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json({ message: "تعذّر إلغاء موافقة التأمين." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
