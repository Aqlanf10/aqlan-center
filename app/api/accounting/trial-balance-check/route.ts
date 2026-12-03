import { NextResponse } from "next/server";
import {
  NO_STORE_HEADERS,
  hasAnyLiveCap,
  requireLiveGovernanceAccess,
} from "@/lib/staff-governance";
import {
  readTrialBalanceMonitorStatus,
  runTrialBalanceVerification,
} from "@/lib/trial-balance-monitor";

export const dynamic = "force-dynamic";

const noStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * قراءة حالة توازن الميزانية اليومية (وللمدير مع `?ensureDaily=1`: تثبيت الفحص اليومي
 * التلقائي وإطلاق التنبيه الفوري فور رصد أي عدم توازن في القيود).
 */
export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["reports.financial.view", "finance.clinic_totals.view"],
    forbiddenMessage: "فحص توازن الميزانية متاح للإدارة والمحاسبة فقط.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const ensureDaily = new URL(request.url).searchParams.get("ensureDaily") === "1";

  try {
    if (ensureDaily && hasAnyLiveCap(actor, ["settings.finance.edit"])) {
      const outcome = await runTrialBalanceVerification({
        trigger: "auto",
        actor: session.username,
        actorRole: session.role,
      });
      if (outcome.busy) {
        const status = await readTrialBalanceMonitorStatus();
        return noStore(status, 200);
      }
      return noStore(outcome.result, 200);
    }

    const status = await readTrialBalanceMonitorStatus();
    return noStore(status, 200);
  } catch {
    return noStore({ message: "تعذّر إجراء فحص توازن الميزانية." }, 500);
  }
}

/**
 * تشغيل فحص فوري يدوي لتوازن الميزانية والقيود المحاسبية بطلب المدير وتسجيله في التدقيق.
 */
export async function POST() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "تشغيل فحص توازن الميزانية الفوري للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  try {
    const outcome = await runTrialBalanceVerification({
      trigger: "manual",
      actor: session.username,
      actorRole: session.role,
    });
    if (outcome.busy) {
      return noStore({ message: "فحص توازن آخر يعمل الآن. أعد المحاولة بعد لحظات." }, 409);
    }
    return noStore(outcome.result, 200);
  } catch {
    return noStore({ message: "تعذّر إتمام فحص توازن الميزانية." }, 500);
  }
}
