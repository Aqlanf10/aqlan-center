import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { clinicDateString } from "@/lib/schedule";
import {
  createWorkSchedule,
  listWorkSchedules,
  type CreateScheduleInput,
} from "@/lib/hr-contracts-attendance";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.directory.view", "hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "عرض الدوام والحضور يتطلب صلاحية الموارد البشرية.",
  });
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const staffId = url.searchParams.get("staffId") || undefined;
  const isDefaultParam = url.searchParams.get("isDefault");
  const isDefault = isDefaultParam !== null ? isDefaultParam === "true" : undefined;

  try {
    const schedules = await listWorkSchedules({ staffId, isDefault });
    return NextResponse.json(schedules, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("Failed to list schedules:", error);
    return NextResponse.json({ message: "تعذّر تحميل جداول العمل." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.attendance.manage", "hr.staff.manage"],
    forbiddenMessage: "إدارة جداول العمل تتطلب صلاحية إدارة الدوام أو الطاقم.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const raw = (body ?? {}) as {
    staffId?: string | number | null;
    department?: string | null;
    name?: string;
    scheduleType?: string;
    shiftPattern?: string;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    workingDays?: number[];
    workDays?: number[];
    shiftStartTime?: string;
    shiftEndTime?: string;
    secondShiftStart?: string | null;
    secondShiftEnd?: string | null;
    gracePeriodMins?: number;
    expectedDailyHours?: number;
    crossesMidnight?: boolean;
  };

  if (!raw.name) {
    return NextResponse.json(
      { message: "يرجى تحديد مسمى الجدول." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const scheduleInput: CreateScheduleInput = {
    staffId: raw.staffId ? Number(raw.staffId) : null,
    department: raw.department || null,
    name: String(raw.name).trim(),
    scheduleType: (raw.scheduleType || raw.shiftPattern || "morning") as CreateScheduleInput["scheduleType"],
    effectiveFrom: raw.effectiveFrom || clinicDateString(new Date(), CLINIC_ZONE_FALLBACK),
    effectiveTo: raw.effectiveTo || null,
    workingDays: Array.isArray(raw.workingDays)
      ? raw.workingDays
      : Array.isArray(raw.workDays)
      ? raw.workDays
      : [0, 1, 2, 3, 4, 6],
    shiftStartTime: raw.shiftStartTime || "09:00",
    shiftEndTime: raw.shiftEndTime || "17:00",
    secondShiftStart: raw.secondShiftStart || null,
    secondShiftEnd: raw.secondShiftEnd || null,
    gracePeriodMins: raw.gracePeriodMins !== undefined ? Number(raw.gracePeriodMins) : undefined,
    expectedDailyHours: raw.expectedDailyHours !== undefined ? Number(raw.expectedDailyHours) : 8,
    crossesMidnight: Boolean(raw.crossesMidnight),
  };

  try {
    const schedule = await createWorkSchedule(scheduleInput, session);
    return NextResponse.json(schedule, { status: 201, headers: NO_STORE_HEADERS });
  } catch (error: unknown) {
    console.error("Failed to create work schedule:", error);
    const message = error instanceof Error && error.message ? error.message : "تعذّر إنشاء جدول العمل.";
    return NextResponse.json(
      { message },
      {
        status: error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
