import { IdentityPreviewError } from "@/lib/hr-identity-preview";
import { HrWorkforceMutationError } from "@/lib/hr-contracts-attendance";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  listAttendanceCorrections,
  requestAttendanceCorrection,
  decideAttendanceCorrection,
  type RequestCorrectionInput,
} from "@/lib/hr-contracts-attendance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const FORBIDDEN_MSG = "إدارة تصحيحات الحضور للمدير وحده.";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({ legacyRoleBoundary: ["admin"],
    anyOf: ["hr.attendance.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const staffId = url.searchParams.get("staffId") || undefined;
  const status = (url.searchParams.get("status") as "pending" | "approved" | "rejected") || undefined;

  try {
    const corrections = await listAttendanceCorrections({ staffId, status });
    return jsonNoStore(corrections);
  } catch (error) {
    console.error("Failed to list corrections:", error);
    return jsonNoStore({ message: "تعذّر تحميل طلبات التصحيح." }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({ legacyRoleBoundary: ["admin"],
    anyOf: ["hr.attendance.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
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

  const payload = (body ?? {}) as Record<string, any>;

  try {
    if (payload.action === "decide") {
      const { id, decision, reason } = payload as {
        id: string;
        decision: "approved" | "rejected";
        reason?: string;
      };
      if (!id || !decision) {
        return jsonNoStore({ message: "يرجى تحديد الطلب والقرار." }, 400);
      }
      const updated = await decideAttendanceCorrection(id, decision, reason ?? null, session);
      return jsonNoStore(updated);
    } else {
      // Create a correction request
      const input = payload as RequestCorrectionInput;
      if (!input.attendanceRecordId || !input.reason) {
        return jsonNoStore(
          { message: "يرجى تحديد سجل الحضور وسبب التصحيح." },
          400
        );
      }
      const created = await requestAttendanceCorrection(input, session);
      return jsonNoStore(created, 201);
    }
  } catch (error: any) {
    console.error("Failed to process correction:", error);
    return jsonNoStore(
      { message: error?.message || "تعذّر معالجة تصحيح الحضور." },
      error instanceof HrWorkforceMutationError || error instanceof IdentityPreviewError ? error.status : 400
    );
  }
}
