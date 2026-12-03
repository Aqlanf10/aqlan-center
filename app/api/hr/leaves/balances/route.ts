import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { clinicDateString } from "@/lib/schedule";
import { resolveClinicZone } from "@/lib/clinicZone";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  listLeaveBalances,
  adjustLeaveBalance,
} from "@/lib/hr-contracts-attendance";

export const dynamic = "force-dynamic";
const currentClinicYear = () => Number(clinicDateString(new Date(), resolveClinicZone(process.env.CLINIC_TIME_ZONE)).slice(0, 4));

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess();
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const url = new URL(request.url);
  const staffId = url.searchParams.get("staffId");
  const yearStr = url.searchParams.get("year");
  const year = yearStr ? parseInt(yearStr, 10) : currentClinicYear();

  if (!staffId) {
    return jsonNoStore({ message: "يرجى تحديد الموظف لجلب أرصدة إجازاته." }, 400);
  }

  try {
    const balances = await listLeaveBalances(staffId, year, session);
    return jsonNoStore(balances);
  } catch (error) {
    console.error("Failed to list balances:", error);
    return jsonNoStore({ message: "تعذّر جلب أرصدة الإجازات." }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "تعديل أرصدة الإجازات للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }

  const payload = (body ?? {}) as {
    staffId?: string;
    leaveTypeId?: string;
    year?: number;
    allocatedDays?: number;
    reason?: string;
  };

  if (!payload.staffId || !payload.leaveTypeId || payload.allocatedDays === undefined) {
    return jsonNoStore(
      { message: "يرجى تحديد الموظف ونوع الإجازة وعدد الأيام المخصصة." },
      400
    );
  }

  const year = payload.year || currentClinicYear();

  try {
    const updated = await adjustLeaveBalance(
      payload.staffId,
      payload.leaveTypeId,
      year,
      Number(payload.allocatedDays),
      payload.reason || "تعديل رصيد",
      session
    );
    return jsonNoStore(updated, 201);
  } catch (error: any) {
    console.error("Failed to adjust balance:", error);
    return jsonNoStore(
      { message: error?.message || "تعذّر تعديل الرصيد." },
      error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400
    );
  }
}
