import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { CollectionAttemptError, retireCollectionAttempt } from "@/lib/collection-attempts";

export const dynamic = "force-dynamic";

/** Prove a collection attempt key's outcome: "committed" (replay it) or "retired" (it can never land). */
export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["finance.payments.collect", "finance.payments.refund", "finance.invoices.create", "settings.finance.edit"],
    forbiddenMessage: "التحقق من محاولة التحصيل للإدارة والاستقبال والصندوق.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const fields = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const state = await retireCollectionAttempt({ idempotencyKey: fields.idempotencyKey, patientId: fields.patientId,
      operation: fields.operation, requestBody: fields.requestBody, originalActor: fields.originalActor }, session);
    return NextResponse.json({ state }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    if (error instanceof CollectionAttemptError) return NextResponse.json({ message: error.message }, { status: error.status, headers: NO_STORE_HEADERS });
    return NextResponse.json({ message: "تعذّر التحقق من المحاولة الآن؛ بقيت محفوظة. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
