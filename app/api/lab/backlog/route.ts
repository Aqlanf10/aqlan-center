import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool } from "@/lib/db";
import { parseLabBacklogQuery } from "@/lib/lab-backlog";
import { readLabBacklog } from "@/lib/lab-backlog-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: NO_STORE_HEADERS });
export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["lab.orders.view", "reports.operational.view"],
    forbiddenMessage: "قائمة متابعة المعمل الشاملة تتطلب صلاحية متابعة المعمل أو التقارير التشغيلية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const input = parseLabBacklogQuery(new URL(request.url).searchParams);
  if (!input) return json({ message: "مرشح أو صفحة غير صالحين." }, 400);
  try {
    const snapshot = await readLabBacklog(getPool(), input, CLINIC_TIME_ZONE, session);
    const recheck = await requireLiveGovernanceAccess({
      anyOf: ["lab.orders.view", "reports.operational.view"],
    });
    if (!recheck.ok || recheck.session.userId !== session.userId || recheck.session.username !== session.username) {
      return json({ message: "تغيّرت الجلسة؛ أعد تسجيل الدخول." }, 401);
    }
    return json(snapshot);
  } catch {
    return json({ message: "تعذّر التحقق من التراكيب المفتوحة. الأعداد غير معروفة؛ أعد المحاولة." }, 503);
  }
}
