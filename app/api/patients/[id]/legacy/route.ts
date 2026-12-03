import { NextResponse } from "next/server";
import { patientLegacyHistory } from "@/lib/db";
import { canAccessPatient, canViewPatientMoney } from "@/lib/patient-access";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * (P1-5ج) سجل النظام القديم لمريض — معالجاته ودفعاته كما كانت، للقراءة.
 * حارس الملف مع صلاحية قراءة ماله: الأرشيف يحتوي مبالغ حتى لو كان مسدّدًا بالكامل.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["finance.patient_balance.view", "finance.invoices.view", "finance.payments.collect"],
    forbiddenMessage: "غير مصرّح لك بالاطلاع على السجل المالي السابق لهذا المريض.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const id = Number((await context.params).id);
  if (!Number.isInteger(id) || id <= 0) return jsonNoStore({ message: "رقم المريض غير صالح." }, 400);
  if (!(await canAccessPatient(session, id))) return jsonNoStore({ message: "الملف غير موجود." }, 404);
  if (!(await canViewPatientMoney(session, id))) {
    return jsonNoStore({ message: "غير مصرّح لك بالاطلاع على السجل المالي السابق لهذا المريض." }, 403);
  }
  try {
    return jsonNoStore(await patientLegacyHistory(id));
  } catch {
    return jsonNoStore({ message: "فشل تحميل سجل النظام القديم." }, 500);
  }
}
