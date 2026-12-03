import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, getSettings } from "@/lib/db";
import { createLegacyTreatment, listLegacyTreatments } from "@/lib/legacy-treatment-db";
import { LEGACY_TREATMENT_MESSAGE, LEGACY_TREATMENT_STATUS, parseLegacyTreatmentRequest } from "@/lib/legacy-treatment";
import { openingBalanceAccess } from "@/lib/opening-access";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { effectiveTemplates } from "@/lib/specialty-templates";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

function patientIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * (INV-LEGACY) الاتفاقات التاريخية لعلاجٍ بدأ قبل النظام — محروسة بالصلاحية المالية الحيّة
 * ونطاق المريض الحيّ.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.patient_balance.view", "finance.invoices.view"],
    forbiddenMessage: "العلاجات السابقة للنظام وأرصدتها ليست من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = patientIdOf((await context.params).id);
  if (patientId === null) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (actor.patientScope !== "all" && !(await canAccessPatient(session, patientId, "canViewPatientPayments"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على حساب هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    const settings = await getSettings().catch(() => null);
    const access = openingBalanceAccess(session.role, settings?.["finance.reception_adds_opening_balance"] === "true");
    const canAdd = access.add && hasAnyLiveCap(actor, ["settings.finance.edit", "finance.invoices.create"]);
    const canEdit = access.edit && hasAnyLiveCap(actor, ["settings.finance.edit"]);
    const canVoid = hasAnyLiveCap(actor, ["settings.finance.edit"]);
    return NextResponse.json(
      {
        agreements: (await listLegacyTreatments(patientId)).filter((agreement) => agreement.documentId === null),
        access: { add: canAdd, edit: canEdit, void: canVoid },
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل العلاجات السابقة للنظام." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/**
 * تسجيل علاجٍ بدأ قبل النظام: اتفاقٌ تاريخي ← بند خطة مغطّى ← حالة تخصصية، والمتبقي وحده رصيدٌ سابق بمحرّكه.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit", "finance.invoices.create"],
    forbiddenMessage: "تسجيل العلاج السابق للنظام ورصيده للمدير والاستقبال المخوَّل.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const settings = await getSettings().catch(() => null);
  const access = openingBalanceAccess(session.role, settings?.["finance.reception_adds_opening_balance"] === "true");
  if (!access.add && !hasAnyLiveCap(actor, ["settings.finance.edit"])) {
    return NextResponse.json(
      { message: "تسجيل العلاج السابق للنظام ورصيده للمدير والاستقبال المخوَّل." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const patientId = patientIdOf((await context.params).id);
  if (patientId === null) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const parsed = parseLegacyTreatmentRequest(body as Record<string, unknown>, clinicDateString(new Date(), CLINIC_TIME_ZONE));
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400, headers: NO_STORE_HEADERS });

  try {
    const canEditOpening = access.edit && hasAnyLiveCap(actor, ["settings.finance.edit"]);
    const result = await createLegacyTreatment({
      patientId, request: parsed.value, actor: session.username, actorRole: session.role, canEditOpening,
      session,
      templates: effectiveTemplates(settings?.["plans.specialty_templates"]).templates,
    });
    if (!result.ok) {
      return NextResponse.json(
        { message: LEGACY_TREATMENT_MESSAGE[result.reason] },
        { status: LEGACY_TREATMENT_STATUS[result.reason], headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { agreement: result.agreement, replayed: result.replayed, caseCreated: result.caseCreated },
      { status: result.replayed ? 200 : 201, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    if (error instanceof DebtRepaymentError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.code === "unauthorized" ? 401 : error.code === "invalid" ? 400 : 409, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json({ message: "تعذّر تسجيل العلاج السابق للنظام. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
