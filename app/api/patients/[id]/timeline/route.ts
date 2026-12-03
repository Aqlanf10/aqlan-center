import { NextResponse } from "next/server";
import { patientTimeline } from "@/lib/db";
import { NO_STORE_HEADERS, hasAnyLiveCap, omitKeys, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { canAccessPatient } from "@/lib/patient-access";
import type { TimelineEvent } from "@/lib/workflow";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

/**
 * الخط الزمني الموحَّد (§٢٩-٣٠): كل أحداث المريض من كل مصادرها في خطٍّ واحد.
 *
 * والمال يُسلب في الخادم لمن لا يملكه — الطبيب افتراضيًا يرى الأحداث بلا مبالغ
 * الفواتير والدفعات (§٣٦): الأثر في الخادم لا في الشاشة.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({ anyOf: ["patients.view", "clinical.record.view", "appointments.view"] });
  if (!gate.ok) return gate.response;
  const { session, actor } = gate;
  const patientId = await idFrom(context);
  if (!patientId) return jsonNoStore({ message: "رقم ملف غير صالح." }, 400);

  if (!(await canAccessPatient(session, patientId))) {
    return jsonNoStore({ message: "هذا الملف ليس من مرضاك." }, 403);
  }

  const limitRaw = Number(new URL(request.url).searchParams.get("limit") ?? 60);
  const limit = Number.isFinite(limitRaw) ? Math.max(10, Math.min(200, limitRaw)) : 60;

  try {
    const events = await patientTimeline(patientId, limit);
    const maySeeFinancial = hasAnyLiveCap(actor, [
      "finance.patient_balance.view",
      "finance.invoices.view",
      "finance.payments.collect",
    ]);
    const scoped: Array<TimelineEvent | Omit<TimelineEvent, "amountMinor" | "currency">> = maySeeFinancial
      ? events
      : events.map((event) =>
          event.kind === "invoice" || event.kind === "payment"
            ? {
                ...omitKeys(event, ["amountMinor", "currency"]),
                title: event.kind === "invoice" ? "فاتورة" : "دفعة",
              }
            : event,
        );
    return jsonNoStore({ events: scoped, canSeeFinancial: maySeeFinancial });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الخط الزمني." }, { status: 500 });
  }
}
