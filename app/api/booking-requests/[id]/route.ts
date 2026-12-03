import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  confirmBookingRequest,
  rejectBookingRequest,
  existingPatientForBookingRequest,
  writeAppointmentInDay,
} from "@/lib/db";
import { loadCapacityContext, resolveService } from "@/lib/capacity-context";
import type { CapacityVerdict } from "@/lib/capacity";
import { actorCanOverride, judgeBookingInDay, recordCapacityOverride } from "@/lib/book-appointment";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["appointments.create", "appointments.edit", "appointments.cancel"],
    forbiddenMessage: "إدارة طلبات الحجز ليست من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الطلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const action = typeof source.action === "string" ? source.action : "";

  try {
    if (action === "reject") {
      if (!hasAnyLiveCap(actor, ["appointments.cancel", "appointments.edit"])) {
        return NextResponse.json({ message: "رفض طلبات الحجز يتطلب صلاحية تعديل أو إلغاء المواعيد." }, { status: 403, headers: NO_STORE_HEADERS });
      }
      const rejected = await rejectBookingRequest(id);
      if (!rejected) {
        return NextResponse.json({ message: "الطلب عولج سلفًا." }, { status: 409, headers: NO_STORE_HEADERS });
      }
      return NextResponse.json(rejected, { headers: NO_STORE_HEADERS });
    }

    if (action === "confirm") {
      if (!hasAnyLiveCap(actor, ["appointments.create"])) {
        return NextResponse.json({ message: "تأكيد طلبات الحجز يتطلب صلاحية إنشاء المواعيد." }, { status: 403, headers: NO_STORE_HEADERS });
      }
      const date = typeof source.date === "string" ? source.date : "";
      const time = typeof source.time === "string" ? source.time : "";
      const durationMinutes = Number(source.durationMinutes ?? 30);
      if (!DATE_PATTERN.test(date)) {
        return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
      }

      /* محرّك السعة نفسه الذي يحمي الحجز اليدوي: تأكيد الطلب حجزٌ كامل، ولو حكم
         بقاعدةٍ أخفَّ لدخل من الباب الخلفي ما مُنع من الأمامي. والحكم والكتابة
         معًا داخل قفل اليوم الذرّي — فلا يفلت تأكيدٌ متزامن من فحصٍ قرأ قبل
         كتابة غيره. */
      const capacityContext = await loadCapacityContext();
      const service = await resolveService({
        serviceId: Number(source.serviceId) > 0 ? Number(source.serviceId) : null,
        appointmentType: typeof source.appointmentType === "string" ? source.appointmentType : null,
      });
      const canOverride = actorCanOverride({
        username: session.username, role: session.role, channel: "ui",
        canOverrideCapacity: hasAnyLiveCap(actor, ["appointments.override_capacity"]),
      });
      const overrideReason = typeof source.overrideReason === "string"
        ? source.overrideReason.trim().slice(0, 300) : "";
      /* التجاوز يُلتقط هنا ليُسجَّل بعد نجاح الكتابة — لا يُهمل كما كان. */
      const overrideState: { verdict: CapacityVerdict | null } = { verdict: null };
      let missingPatientCreateCap = false;
      const result = await writeAppointmentInDay({
        date,
        judge: async (sameDay, client) => {
          const existingPatientId = await existingPatientForBookingRequest(id, client);
          if (!existingPatientId && !hasAnyLiveCap(actor, ["patients.create"])) {
            missingPatientCreateCap = true;
            return { ok: false as const, conflict: { message: "تأكيد الحجز لمريض جديد يتطلب صلاحية إضافة المرضى." } };
          }
          const judged = await judgeBookingInDay({
            sameDay, client, date, time, durationMinutes, service,
            context: capacityContext, canOverride, overrideReason,
            // (P2-3) مريضٌ قائم بهاتف الطلب لا يُحجز فوق موعده.
            patientId: existingPatientId,
          });
          if (!judged.ok) return { ok: false as const, conflict: judged.conflict };
          if (judged.overridden) overrideState.verdict = judged.verdict;
          return { ok: true as const };
        },
        commit: (client) => confirmBookingRequest({ id, date, time, durationMinutes }, client),
      });
      if (!result.ok) {
        return NextResponse.json(result.conflict, { status: missingPatientCreateCap ? 403 : 409, headers: NO_STORE_HEADERS });
      }
      const confirmed = result.value;
      if (!confirmed) {
        return NextResponse.json({ message: "الطلب عولج سلفًا." }, { status: 409, headers: NO_STORE_HEADERS });
      }
      if (overrideState.verdict) {
        await recordCapacityOverride({
          appointmentId: (confirmed as { appointmentId?: number; id?: number }).appointmentId
            ?? (confirmed as { id?: number }).id ?? id,
          verdict: overrideState.verdict, date, time, reason: overrideReason,
          serviceName: service?.nameAr, actor: session.username,
          actorRole: session.role, channel: "ui",
        });
      }
      return NextResponse.json(confirmed, { status: 201, headers: NO_STORE_HEADERS });
    }

    return NextResponse.json({ message: "إجراء غير معروف." }, { status: 400, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
