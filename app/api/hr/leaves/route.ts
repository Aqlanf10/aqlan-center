import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  listLeaveRequests,
  createLeaveRequest,
  listLeaveTypes,
  leaveStaffOptions,
  type CreateLeaveRequestInput,
  type HrLeaveRequestStatus,
  type HrLeaveRequestView,
  type HrLeaveTypeCode,
} from "@/lib/hr-contracts-attendance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  const includeTypes = url.searchParams.get("types") === "true";
  const staffIdStr = url.searchParams.get("staffId");
  const staffId = staffIdStr ? parseInt(staffIdStr, 10) : undefined;
  const rawStatus = url.searchParams.get("status");
  const status = (rawStatus as HrLeaveRequestStatus | null) || undefined;
  const startDate = url.searchParams.get("startDate") || undefined;
  const endDate = url.searchParams.get("endDate") || undefined;

  try {
    const requests = await listLeaveRequests({ staffId, status, startDate, endDate }, session);
    if (includeTypes) {
      const types = await listLeaveTypes();
      return jsonNoStore({ requests, types, staff: await leaveStaffOptions(session) });
    }
    return jsonNoStore(requests);
  } catch (error) {
    console.error("Failed to list leaves:", error);
    return jsonNoStore({ message: "تعذّر تحميل الإجازات." }, 500);
  }
}

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const payload = (body ?? {}) as Record<string, unknown>;
  const leaveTypeCode = (payload.leaveTypeCode || payload.leaveTypeId) as HrLeaveTypeCode | undefined;
  if (!payload.staffId || !leaveTypeCode || !payload.startDate || !payload.endDate) {
    return NextResponse.json(
      { message: "يرجى تحديد الموظف ونوع الإجازة وتاريخ البدء والانتهاء." },
      { status: 400 }
    );
  }

  try {
    const start = new Date(String(payload.startDate));
    const end = new Date(String(payload.endDate));
    const diffDays = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    const daysCount = payload.daysCount ? Number(payload.daysCount) : diffDays;

    const input: CreateLeaveRequestInput = {
      staffId: Number(payload.staffId),
      leaveTypeCode,
      startDate: String(payload.startDate),
      endDate: String(payload.endDate),
      daysCount,
      reason: String(payload.reason || "طلب إجازة"),
      isPartialDay: Boolean(payload.isPartialDay),
      partialHours: payload.partialHours ? Number(payload.partialHours) : null,
      attachmentRefs: Array.isArray(payload.attachmentRefs)
        ? (payload.attachmentRefs as HrLeaveRequestView["attachmentRefs"])
        : [],
    };
    const leave = await createLeaveRequest(input, session);
    return jsonNoStore(leave, 201);
  } catch (error: unknown) {
    console.error("Failed to create leave request:", error);
    const message = error instanceof Error && error.message ? error.message : "تعذّر رفع طلب الإجازة.";
    return NextResponse.json(
      { message },
      { status: error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400 }
    );
  }
}
