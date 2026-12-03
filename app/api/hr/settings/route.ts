import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { hrPayrollWriteAuthorizer } from "@/lib/hr-payroll-authority";
import { getPool } from "@/lib/db";
import { withIsolation } from "@/lib/transactions";
import { hrTemporalAuthority } from "@/lib/hr-temporal-authority";
import { HrHistoryError } from "@/lib/hr-temporal-request";
import { hrHistoryErrorResponse } from "@/lib/hr-temporal-http";
import {
  getHrSettings,
  updateHrSettings,
  HrPayrollError,
} from "@/lib/hr-payroll";
import type { HrSettings } from "@/lib/hr-payroll-shared";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const FORBIDDEN_MSG = "إعدادات الموارد البشرية للمدير وحده.";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  try {
    const authority = hrTemporalAuthority(session, request.signal);
    const settings = await withIsolation(getPool(), 'REPEATABLE READ', async client => {
      await authority.verify(client);
      const result = await getHrSettings(client);
      await authority.verify(client); authority.assertCurrent(); return result;
    });
    return jsonNoStore(settings);
  } catch (error) {
    if (error instanceof HrHistoryError) return hrHistoryErrorResponse(error);
    console.error("Failed to get HR settings:", error);
    return jsonNoStore({ message: "تعذّر جلب إعدادات الموارد البشرية." }, 500);
  }
}

export async function PATCH(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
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

  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonNoStore({message:"طلب غير صالح."},400);
  const patch = body as Partial<HrSettings>;

  try {
    const updated = await updateHrSettings(patch, session, hrPayrollWriteAuthorizer(session));
    return jsonNoStore(updated);
  } catch (error) {
    if (error instanceof HrPayrollError) return jsonNoStore({message:error.message,code:error.code},error.status);
    console.error("Failed to update HR settings:", error);
    return jsonNoStore(
      { message: "تعذّر حفظ إعدادات الموارد البشرية." },
      500
    );
  }
}
