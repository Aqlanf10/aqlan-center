import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/canonical-patient-http";
import {
  canonicalInsuranceCompaniesGet,
  canonicalInsuranceCompaniesPost,
} from "@/lib/canonical-insurance";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  createInsuranceCompany,
  InsuranceError,
  listInsuranceCompanies,
} from "@/lib/insurance-db";
import { isCurrency, type Currency } from "@/lib/money";
import { isAdmin } from "@/lib/roles";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const READ_ROLES = new Set(["admin", "reception", "cashier", "accountant"]);

export async function GET(request: Request) {
  const canonical = await canonicalInsuranceCompaniesGet(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!READ_ROLES.has(session.role)) {
    return NextResponse.json({ message: "هذا القسم خارج صلاحيات دورك." }, { status: 403, headers: NO_STORE });
  }
  try {
    const url = new URL(request.url);
    const activeOnly =
      url.searchParams.get("activeOnly") === "true" ||
      session.role === "reception" ||
      session.role === "cashier";
    const companies = await listInsuranceCompanies({ activeOnly });
    return NextResponse.json({ companies }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل شركات التأمين." }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const canonical = await canonicalInsuranceCompaniesPost(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إضافة شركات التأمين للمدير وحده." }, { status: 403, headers: NO_STORE });
  }
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE });
    }
    const raw = body as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name : "";
    const defaultCurrency: Currency = isCurrency(raw.defaultCurrency) ? raw.defaultCurrency : "YER";
    const company = await createInsuranceCompany({
      name,
      code: typeof raw.code === "string" ? raw.code : null,
      phone: typeof raw.phone === "string" ? raw.phone : null,
      email: typeof raw.email === "string" ? raw.email : null,
      contactPerson: typeof raw.contactPerson === "string" ? raw.contactPerson : null,
      defaultCurrency,
      ...(raw.defaultCoveragePercent !== undefined ? { defaultCoveragePercent: Number(raw.defaultCoveragePercent) } : {}),
      ...(raw.maxCoverageMinor !== undefined
        ? { maxCoverageMinor: raw.maxCoverageMinor === null || raw.maxCoverageMinor === "" ? null : Number(raw.maxCoverageMinor) }
        : {}),
      ...(typeof raw.receivableAccountCode === "string" ? { receivableAccountCode: raw.receivableAccountCode } : {}),
      ...(typeof raw.settlementAssetAccountCode === "string" ? { settlementAssetAccountCode: raw.settlementAssetAccountCode } : {}),
      note: typeof raw.note === "string" ? raw.note : null,
      createdBy: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ company }, { status: 201, headers: NO_STORE });
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    if (error instanceof InsuranceError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.code === "conflict" ? 409 : error.code === "missing" ? 404 : 400, headers: NO_STORE },
      );
    }
    return NextResponse.json({ message: "تعذّر حفظ شركة التأمين." }, { status: 500, headers: NO_STORE });
  }
}
