import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { correctHistoricalDocument } from "@/lib/legacy-treatment-document-db";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { historicalDocumentError } from "@/lib/historical-document-http";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string; documentId: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit", "finance.invoices.edit"],
    forbiddenMessage: "تصحيح الاتفاق يتطلب صلاحية مالية إدارية.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const params = await context.params;
    const patientId = Number(params.id);
    const documentId = Number(params.documentId);
    if (!Number.isSafeInteger(patientId) || patientId <= 0 || !Number.isSafeInteger(documentId) || documentId <= 0) {
      throw new DebtRepaymentError("invalid", "هوية الاتفاق غير صالحة.");
    }
    const source = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new DebtRepaymentError("invalid", "طلب غير صالح.");
    }
    return NextResponse.json(
      await correctHistoricalDocument(patientId, documentId, source as Record<string, unknown>, session),
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return historicalDocumentError(error);
  }
}
