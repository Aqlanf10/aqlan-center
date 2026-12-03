import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  getWorkScheduleById,
  updateWorkSchedule,
  type UpdateScheduleInput,
} from "@/lib/hr-contracts-attendance";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.directory.view", "hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "عرض الدوام والحضور يتطلب صلاحية الموارد البشرية.",
  });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const schedule = await getWorkScheduleById(id);
    if (!schedule) {
      return NextResponse.json({ message: "الجدول غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(schedule, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Failed to get schedule:", error);
    return NextResponse.json({ message: "تعذّر جلب جدول العمل." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "إدارة جداول العمل تتطلب صلاحية إدارة الدوام أو الطاقم.",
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

  const payload = (body ?? {}) as UpdateScheduleInput;

  try {
    const updated = await updateWorkSchedule(id, payload, session);
    return NextResponse.json(updated, { headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    console.error("Failed to update work schedule:", error);
    const message = error instanceof Error && error.message ? error.message : "تعذّر تعديل جدول العمل.";
    return NextResponse.json(
      { message },
      {
        status: error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
