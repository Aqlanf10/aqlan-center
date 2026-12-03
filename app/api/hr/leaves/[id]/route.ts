import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  decideLeaveRequest,
  listLeaveRequests,
} from "@/lib/hr-contracts-attendance";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess();
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const { id } = await params;
  try {
    const list = await listLeaveRequests({}, session);
    const found = list.find((item) => item.id === Number(id));
    if (!found) {
      return NextResponse.json({ message: "طلب الإجازة غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(found, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Failed to get leave request:", error);
    return NextResponse.json({ message: "تعذّر جلب طلب الإجازة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "قرار الإجازة يتطلب صلاحية إدارة الدوام أو الطاقم.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const { id } = await params;
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const payload = (body ?? {}) as {
    status?: "approved" | "rejected" | "cancelled";
    decisionNotes?: string;
  };

  if (!payload.status) {
    return NextResponse.json({ message: "يرجى تحديد القرار (قبول أو رفض أو إلغاء)." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const updated = await decideLeaveRequest(
      Number(id),
      payload.status,
      payload.decisionNotes || "تحديث حالة الإجازة",
      session
    );
    return NextResponse.json(updated, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    console.error("Failed to decide leave request:", error);
    const message = error instanceof Error && error.message ? error.message : "تعذّر اتخاذ قرار بشأن الإجازة.";
    return NextResponse.json(
      { message },
      {
        status: error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
