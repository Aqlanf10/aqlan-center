import { NextResponse } from "next/server";
import { chairCount } from "@/lib/settings";
import { AppointmentConflictError, createAppointment, getSettings, listAppointmentsByDate, listParties } from "@/lib/db";
import { checkSlot, nextFreeTime, occupiesChair, toMinutes, type Appointment } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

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

export async function GET(request: Request) {
  if (!(await requireSession())) return denied();
  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await listAppointmentsByDate(date));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل مواعيد اليوم." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await requireSession())) return denied();
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const source = (body ?? {}) as Record<string, unknown>;
  const patientId = Number(source.patientId);
  const date = typeof source.date === "string" ? source.date : "";
  const time = typeof source.time === "string" ? source.time : "";
  const durationMinutes = Number(source.durationMinutes ?? 30);
  const note = typeof source.note === "string" ? source.note.trim().slice(0, 300) : "";
  const appointmentType = typeof source.appointmentType === "string" && source.appointmentType.trim()
    ? source.appointmentType.trim().slice(0, 100) : null;
  const chair = optionalPositiveInt(source.chair);
  const doctorId = optionalPositiveInt(source.doctorId);

  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "اختر المريض أولًا." }, { status: 400 });
  }
  if (!DATE_PATTERN.test(date)) {
    return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
  }

  try {
    const settings = await getSettings();
    const chairs = chairCount(settings);
    if (source.chair !== null && source.chair !== undefined && source.chair !== "" && chair === null) {
      return NextResponse.json({ message: "رقم الكرسي غير صالح." }, { status: 400 });
    }
    if (chair !== null && chair > chairs) {
      return NextResponse.json({ message: `الكرسي ${chair} خارج عدد كراسي المركز (${chairs}).` }, { status: 400 });
    }

    if (source.doctorId !== null && source.doctorId !== undefined && source.doctorId !== "" && doctorId === null) {
      return NextResponse.json({ message: "الطبيب غير صالح." }, { status: 400 });
    }
    if (doctorId !== null) {
      const doctors = await listParties("doctor");
      if (!doctors.some((doctor) => doctor.id === doctorId && doctor.isActive)) {
        return NextResponse.json({ message: "الطبيب غير موجود أو غير نشط." }, { status: 400 });
      }
    }

    const sameDay = await listAppointmentsByDate(date);
    const verdict = checkSlot(sameDay, date, time, durationMinutes, chairs);
    if (!verdict.allowed) {
      const suggestion = nextFreeTime(sameDay, date, time, durationMinutes, chairs);
      return NextResponse.json({
        message: verdict.reason,
        suggestion,
        suggestionMessage: suggestion ? `أقرب وقت متاح: ${suggestion}` : "لا يوجد وقت متاح في هذا اليوم.",
      }, { status: 409 });
    }

    if (chair !== null && sameDay.some((one) => one.chair === chair && overlaps(one, time, durationMinutes))) {
      return NextResponse.json({ message: `الكرسي ${chair} مشغول في هذا الوقت.` }, { status: 409 });
    }
    if (doctorId !== null && sameDay.some((one) => one.doctorId === doctorId && overlaps(one, time, durationMinutes))) {
      return NextResponse.json({ message: "الطبيب لديه موعد متقاطع في هذا الوقت." }, { status: 409 });
    }

    const created = await createAppointment({
      patientId, date, time, durationMinutes, appointmentType, chair, doctorId,
      note: note || null,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof AppointmentConflictError) {
      return NextResponse.json({
        message: error.message,
        suggestion: error.suggestion,
        suggestionMessage: error.suggestion ? `أقرب وقت متاح: ${error.suggestion}` : "لا يوجد وقت متاح في هذا اليوم.",
      }, { status: 409 });
    }
    return NextResponse.json({ message: "تعذّر حجز الموعد. أعد المحاولة." }, { status: 500 });
  }
}
