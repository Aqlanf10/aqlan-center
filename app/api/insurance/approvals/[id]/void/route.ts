import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/canonical-patient-http";
import { canonicalInsuranceApprovalVoidPost } from "@/lib/canonical-insurance";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { InsuranceError, voidInsuranceApproval } from "@/lib/insurance-db";
import { isAdmin } from "@/lib/roles";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await context.params;
  const canonical = await canonicalInsuranceApprovalVoidPost(request, rawId);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إلغاء موافقة التأمين للمدير وحده." }, { status: 403, headers: NO_STORE });
  }

  const approvalId = Number(rawId);
  if (!Number.isSafeInteger(approvalId) || approvalId <= 0) {
    return NextResponse.json({ message: "معرّف موافقة التأمين غير صالح." }, { status: 400, headers: NO_STORE });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "سبب الإلغاء مطلوب." }, { status: 400, headers: NO_STORE });
    }
    const raw = body as Record<string, unknown>;
    const approval = await voidInsuranceApproval({
      approvalId,
      reason: typeof raw.reason === "string" ? raw.reason : "",
      voidedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ approval }, { headers: NO_STORE });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400, headers: NO_STORE },
      );
    }
    return NextResponse.json({ message: "تعذّر إلغاء موافقة التأمين." }, { status: 500, headers: NO_STORE });
  }
}
