import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool } from "@/lib/db";
import { parseOperationalQuery } from "@/lib/leadership-operations";
import { readOperationalOverview } from "@/lib/leadership-operations-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: NO_STORE_HEADERS });
const EXEC_OPS_CAPS = ["reports.financial.view", "reports.operational.view", "finance.clinic_totals.view"] as const;

export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: EXEC_OPS_CAPS,
    forbiddenMessage: "المراجعة التشغيلية للإدارة فقط.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const input = parseOperationalQuery(new URL(request.url).searchParams, new Date(), CLINIC_TIME_ZONE);
  if (!input) return json({ message: "اختر يومًا صحيحًا ومسار مراجعة صالحًا." }, 400);
  const overview = await readOperationalOverview(getPool(), input, CLINIC_TIME_ZONE);
  // A capability change, logout, expiry or disabled account during the read must not publish the result.
  const current = await requireLiveGovernanceAccess({
    anyOf: EXEC_OPS_CAPS,
    forbiddenMessage: "تغيّرت الجلسة أو الصلاحية. أعد تسجيل الدخول.",
  });
  if (!current.ok || current.session.userId !== session.userId) {
    return json({ message: "تغيّرت الجلسة. سجّل الدخول من جديد." }, 401);
  }
  return json(overview);
}
