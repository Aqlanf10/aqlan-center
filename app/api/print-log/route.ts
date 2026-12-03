import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getPrescription, recordAudit, recordPrint } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { canReadExpenseVoucher } from "@/lib/expense-voucher-access";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const DOC_TYPES = ["receipt", "invoice", "voucher", "statement", "prescription"] as const;

/**
 * يسجّل طبعة مستند ويقول إن كانت إعادة.
 *
 * يُستدعى عند الضغط على «اطبع» لا عند فتح الصفحة.
 */
export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess();
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const docType = String(source.docType ?? "");
  let docId = String(source.docId ?? "");
  if (!(DOC_TYPES as readonly string[]).includes(docType) || !docId) {
    return NextResponse.json({ message: "مستند غير معروف." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  /* الوصفات وثائق سريرية، وسندات الصرف والمستندات المالية محروسة بالصلاحيات الحيّة لكل نوع. */
  if (docType === "prescription") {
    if (!hasAnyLiveCap(actor, ["clinical.prescriptions.view", "clinical.prescriptions.create"])) {
      return NextResponse.json({ message: "طباعة الوصفات تتطلب صلاحية الوصفات السريرية." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    // The log must be scoped to the same saved patient document as the print
    // page. Logging is neither issuance nor a record of dispensing medication.
    const rxId = Number(docId);
    if (!/^\d+$/.test(docId) || !Number.isSafeInteger(rxId) || rxId <= 0) {
      return NextResponse.json({ message: "رقم الوصفة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const saved = await getPrescription(rxId).catch(() => null);
    if (!saved || !await canAccessPatient(session, saved.patientId).catch(() => false)) {
      return NextResponse.json({ message: "الوصفة غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    docId = String(saved.id);
  } else if (docType === "voucher") {
    if (!hasAnyLiveCap(actor, ["finance.expenses.view", "finance.expenses.create"]) || !canReadExpenseVoucher(session)) {
      return NextResponse.json({ message: "لا تملك صلاحية الوصول إلى سندات الصرف." }, { status: 403, headers: NO_STORE_HEADERS });
    }
  } else if (!hasAnyLiveCap(actor, [
    "finance.receipts.print_own",
    "finance.receipts.print_all",
    "finance.invoices.view",
    "finance.patient_balance.view",
    "finance.payments.collect",
  ])) {
    return NextResponse.json({ message: "طباعة المستندات المالية ليست من صلاحيتك." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  try {
    const previous = await recordPrint({ docType, docId, printedBy: session.username });
    if (previous > 0) {
      await recordAudit({
        action: "document.reprint", entity: docType, entityId: docId,
        details: { الطبعة_رقم: previous + 1 },
        actor: session.username, actorRole: session.role,
      });
    }
    return NextResponse.json({ reprint: previous > 0, previous }, { headers: NO_STORE_HEADERS });
  } catch {
    // الطباعة لا تُمنع لتعذّر التسجيل: ورقةٌ بلا علامة أهون من مريض بلا سند.
    return NextResponse.json({ reprint: false, previous: 0 }, { headers: NO_STORE_HEADERS });
  }
}
