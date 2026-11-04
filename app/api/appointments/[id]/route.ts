import { NextResponse } from "next/server";
import {
  CLINIC_TIME_ZONE,
  AppointmentConflictError,
  appointmentById,
  arriveAppointment,
  closePastBooking,
  getSettings,
  listAppointmentsByDate,
  listParties,
  markReminderSent,
  setAppointmentStatus,
  updateAppointmentSchedule,
} from "@/lib/db";
import { chairCount } from "@/lib/settings";
import { checkSlot, clinicDateString, occupiesChair, toMinutes, type Appointment } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function optionalPositiveInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function overlaps(a: Appointment, time: string, durationMinutes: number): boolean {
  if (!occupiesChair(a.status)) return false;
  const start = toMinutes(time);
  const other = toMinutes(a.scheduledTime);
  if (start === null || other === null) return false;
  return other < start + durationMinutes && start < other + Math.max(1, a.durationMinutes);
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!(await requireSession())) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الموعد غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const action = typeof source.action === "string" ? String(source.action) : "";

  try {
    if (action === "arrive") {
      const ok = await arriveAppointment(id);
      if (!ok) {
        return NextResponse.json(
          { message: "سُجّل وصوله بالفعل أو تغيّرت حالة الموعد." },
          { status: 409 },
        );
      }
      return NextResponse.json({ ok: true });
    }

    if (action === "reminded") {
      const ok = await markReminderSent(id);
      if (!ok) return NextResponse.json({ message: "الموعد غير موجود." }, { status: 404 });
      return NextResponse.json({ ok: true });
    }

    if (action === "cancel" || action === "no_show") {
      const updated = await setAppointmentStatus(id, action === "cancel" ? "cancelled" : "no_show");
      if (!updated) return NextResponse.json({ message: "الموعد غير موجود." }, { status: 404 });
      return NextResponse.json(updated);
    }

    if (action === "done") {
      const updated = await closePastBooking(id, clinicDateString(new Date(), CLINIC_TIME_ZONE));
      if (!updated) {
        return NextResponse.json(
          { message: "لا يُغلق إلّا موعدٌ مضى وما زال محجوزًا — راجع القائمة، فقد قرّر فيه غيرُك." },
          { status: 409 },
        );
      }
      return NextResponse.json(updated);
    }

    if (action === "reschedule" || action === "assign") {
      const current = await appointmentById(id);
      if (!current) return NextResponse.json({ message: "الموعد غير موجود." }, { status: 404 });
      if (current.status !== "booked" && current.status !== "arrived") {
        return NextResponse.json({ message: "الموعد المغلق أو الملغى لا يمكن نقله." }, { status: 409 });
      }

      const date = typeof source.date === "string" ? source.date : current.scheduledDate;
      const time = typeof source.time === "string" ? source.time : current.scheduledTime;
      const durationMinutes = source.durationMinutes === undefined
        ? current.durationMinutes : Number(source.durationMinutes);
      const appointmentType = source.appointmentType === undefined
        ? current.appointmentType ?? null
        : typeof source.appointmentType === "string" && source.appointmentType.trim()
          ? source.appointmentType.trim().slice(0, 100) : null;
      const chair = source.chair === undefined ? current.chair ?? null : optionalPositiveInt(source.chair);
      const doctorId = source.doctorId === undefined ? current.doctorId ?? null : optionalPositiveInt(source.doctorId);

      if (!DATE_PATTERN.test(date) || toMinutes(time) === null) {
        return NextResponse.json({ message: "التاريخ أو الوقت غير صالح." }, { status: 400 });
      }
      if (!Number.isFinite(durationMinutes) || durationMinutes < 5 || durationMinutes > 480) {
        return NextResponse.json({ message: "مدة الموعد غير صالحة." }, { status: 400 });
      }
      if (source.chair !== undefined && source.chair !== null && source.chair !== "" && chair === null) {
        return NextResponse.json({ message: "رقم الكرسي غير صالح." }, { status: 400 });
      }
      if (source.doctorId !== undefined && source.doctorId !== null && source.doctorId !== "" && doctorId === null) {
        return NextResponse.json({ message: "الطبيب غير صالح." }, { status: 400 });
      }

      const settings = await getSettings();
      const chairs = chairCount(settings);
      if (chair !== null && chair > chairs) {
        return NextResponse.json({ message: `الكرسي ${chair} خارج عدد كراسي المركز (${chairs}).` }, { status: 400 });
      }

      if (doctorId !== null) {
        const doctors = await listParties("doctor");
        if (!doctors.some((doctor) => doctor.id === doctorId && doctor.isActive)) {
          return NextResponse.json({ message: "الطبيب غير موجود أو غير نشط." }, { status: 400 });
        }
      }

      const sameDay = await listAppointmentsByDate(date);
      const verdict = checkSlot(sameDay, date, time, durationMinutes, chairs, id);
      if (!verdict.allowed) return NextResponse.json({ message: verdict.reason }, { status: 409 });

      const others = sameDay.filter((one) => one.id !== id);
      if (chair !== null && others.some((one) => one.chair === chair && overlaps(one, time, durationMinutes))) {
        return NextResponse.json({ message: `الكرسي ${chair} مشغول في هذا الوقت.` }, { status: 409 });
      }
      if (doctorId !== null && others.some((one) => one.doctorId === doctorId && overlaps(one, time, durationMinutes))) {
        return NextResponse.json({ message: "الطبيب لديه موعد متقاطع في هذا الوقت." }, { status: 409 });
      }

      const updated = await updateAppointmentSchedule({
        id, date, time, durationMinutes: Math.round(durationMinutes),
        chair, doctorId, appointmentType,
      });
      if (!updated) {
        return NextResponse.json({ message: "تعذّر نقل الموعد؛ ربما تغيّرت حالته." }, { status: 409 });
      }
      return NextResponse.json(updated);
    }

    return NextResponse.json({ message: "إجراء غير معروف." }, { status: 400 });
  } catch (error) {
    if (error instanceof AppointmentConflictError) {
      return NextResponse.json({
        message: error.message,
        suggestion: error.suggestion,
        suggestionMessage: error.suggestion ? `أقرب وقت متاح: ${error.suggestion}` : "لا يوجد وقت متاح في هذا اليوم.",
      }, { status: 409 });
    }
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500 });
  }
}
