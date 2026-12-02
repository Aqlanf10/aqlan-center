import { NextResponse } from "next/server";
import { canViewFinancialReports, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  readTrialBalanceMonitorStatus,
  runTrialBalanceVerification,
} from "@/lib/trial-balance-monitor";

export const dynamic = "force-dynamic";

const noStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const denied = () =>
  noStore({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);

const forbidden = () =>
  noStore({ message: "فحص توازن الميزانية متاح للإدارة والمحاسبة فقط." }, 403);

/**
 * قراءة حالة توازن الميزانية اليومية (وللمدير مع `?ensureDaily=1`: تثبيت الفحص اليومي
 * التلقائي وإطلاق التنبيه الفوري فور رصد أي عدم توازن في القيود).
 */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!canViewFinancialReports(session.role)) return forbidden();

  const ensureDaily = new URL(request.url).searchParams.get("ensureDaily") === "1";

  try {
    if (ensureDaily && isAdmin(session.role)) {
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
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return noStore({ message: "تشغيل فحص توازن الميزانية الفوري للمدير وحده." }, 403);
  }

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
