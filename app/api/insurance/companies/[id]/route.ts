import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/canonical-patient-http";
import { canonicalInsuranceCompanyPatch } from "@/lib/canonical-insurance";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { InsuranceError, updateInsuranceCompany } from "@/lib/insurance-db";
import { isCurrency } from "@/lib/money";
import { isAdmin } from "@/lib/roles";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id: rawId } = await context.params;
  const canonical = await canonicalInsuranceCompanyPatch(request, rawId);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "تعديل شركات التأمين للمدير وحده." }, { status: 403, headers: NO_STORE });
  }

  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ message: "معرّف شركة التأمين غير صالح." }, { status: 400, headers: NO_STORE });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE });
    }
    const raw = body as Record<string, unknown>;
    const company = await updateInsuranceCompany({
      id,
      ...(typeof raw.name === "string" ? { name: raw.name } : {}),
      ...(raw.code !== undefined ? { code: typeof raw.code === "string" ? raw.code : null } : {}),
      ...(raw.phone !== undefined ? { phone: typeof raw.phone === "string" ? raw.phone : null } : {}),
      ...(raw.email !== undefined ? { email: typeof raw.email === "string" ? raw.email : null } : {}),
      ...(raw.contactPerson !== undefined ? { contactPerson: typeof raw.contactPerson === "string" ? raw.contactPerson : null } : {}),
      ...(raw.defaultCurrency !== undefined && isCurrency(raw.defaultCurrency) ? { defaultCurrency: raw.defaultCurrency } : {}),
      ...(raw.defaultCoveragePercent !== undefined ? { defaultCoveragePercent: Number(raw.defaultCoveragePercent) } : {}),
      ...(raw.maxCoverageMinor !== undefined
        ? { maxCoverageMinor: raw.maxCoverageMinor === null || raw.maxCoverageMinor === "" ? null : Number(raw.maxCoverageMinor) }
        : {}),
      ...(typeof raw.receivableAccountCode === "string" ? { receivableAccountCode: raw.receivableAccountCode } : {}),
      ...(typeof raw.settlementAssetAccountCode === "string" ? { settlementAssetAccountCode: raw.settlementAssetAccountCode } : {}),
      ...(typeof raw.isActive === "boolean" ? { isActive: raw.isActive } : {}),
      ...(raw.note !== undefined ? { note: typeof raw.note === "string" ? raw.note : null } : {}),
      updatedBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ company }, { headers: NO_STORE });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400, headers: NO_STORE },
      );
    }
    return NextResponse.json({ message: "تعذّر تحديث شركة التأمين." }, { status: 500, headers: NO_STORE });
  }
}
