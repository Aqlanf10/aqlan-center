import { NextResponse } from "next/server";
import { canAccessPatient } from "@/lib/patient-access";
import { readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { createHistoricalDocument, listHistoricalDocuments } from "@/lib/legacy-treatment-document-db";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { historicalDocumentError } from "@/lib/historical-document-http";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.patient_balance.view", "finance.invoices.view"],
    forbiddenMessage: "غير مصرّح لك بعرض الاتفاقات.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const patientId = Number((await context.params).id);
  if (actor.patientScope !== "all" && !(await canAccessPatient(session, patientId, "canViewPatientPayments"))) {
    return NextResponse.json({ message: "غير مصرّح لك بعرض الاتفاقات." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    if (!Number.isSafeInteger(patientId) || patientId <= 0) {
      throw new DebtRepaymentError("invalid", "رقم المريض غير صالح.");
    }
    return NextResponse.json({ documents: await listHistoricalDocuments(patientId) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return historicalDocumentError(error);
  }
}

export async function POST(request: Request, context: Context) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit", "finance.invoices.create"],
    forbiddenMessage: "تسجيل الاتفاق للمدير والاستقبال المخوّل.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const patientId = Number((await context.params).id);
    if (!Number.isSafeInteger(patientId) || patientId <= 0) {
      throw new DebtRepaymentError("invalid", "رقم المريض غير صالح.");
    }
    const source = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new DebtRepaymentError("invalid", "طلب غير صالح.");
    }
    const result = await createHistoricalDocument(patientId, source as Record<string, unknown>, session);
    return NextResponse.json(result, { status: result.replayed ? 200 : 201, headers: NO_STORE_HEADERS });
  } catch (error) {
    return historicalDocumentError(error);
  }
}
