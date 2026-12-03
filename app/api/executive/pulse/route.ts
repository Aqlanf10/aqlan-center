import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool } from "@/lib/db";
import { parsePulseQuery } from "@/lib/leadership-pulse";
import { readLeadershipPulse } from "@/lib/leadership-pulse-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
const EXEC_PULSE_CAPS = ["reports.financial.view", "reports.operational.view", "finance.clinic_totals.view"] as const;
export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: EXEC_PULSE_CAPS,
    forbiddenMessage: "مراجعة القيادة للإدارة فقط.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const input = parsePulseQuery(new URL(request.url).searchParams, new Date(), CLINIC_TIME_ZONE);
  if (!input) return json({ message: "اختر مصدرًا ويومًا وصفحة صحيحة." }, 400);
  try {
    const data = await readLeadershipPulse(getPool(), input, CLINIC_TIME_ZONE, session);
    const current = await requireLiveGovernanceAccess({
      anyOf: EXEC_PULSE_CAPS,
      forbiddenMessage: "تغيّرت الجلسة أو الصلاحية. أعد تسجيل الدخول.",
    });
    if (!current.ok || current.session.userId !== session.userId || current.session.username !== session.username) {
      return json({ message: "تغيّرت الجلسة أو الصلاحية. أعد تسجيل الدخول." }, 401);
    }
    return json(data);
 } catch { return json({message:"تعذّر التحقق من المصدر. العدد غير معروف؛ أعد المحاولة."},503); }
}
