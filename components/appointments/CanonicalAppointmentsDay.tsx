"use client";

import { useEffect, useId, useState } from "react";
import { Modal } from "@/components/Modal";
import { QuickAppointmentModal } from "@/components/QuickAppointmentModal";
import { useSession } from "@/components/SessionProvider";
import { useReturnBookingContext } from "@/components/useReturnBookingContext";
import type { Appointment } from "@/lib/schedule";

// These commands are mounted inside the classic schedule only for a canonical session.
/** Who fits the freed slot: names and reasons from the canonical waiting-list match
 * (GET /api/waiting-list?date=&time=), inside the actor's scope, only on request. */
export function FreedSlotNotice({ freed, canBook, onBooked }: { freed: Freed; canBook: boolean; onBooked: () => void }) {
  const [candidates, setCandidates] = useState<{ id: number; patientName: string; matchReason: string }[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* «احجز له» بعد أن يوافق المريض: الحجز عبر محرّك السعة نفسه، ويُغلق صفّه في المعاملة نفسها. */
  async function bookFor(id: number) {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/waiting-list/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "book", date: freed.slot.date, time: freed.slot.time }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        const reasons: string[] = Array.isArray(payload?.conflict?.reasons) ? payload.conflict.reasons : [];
        setMessage([payload?.message ?? "تعذّر الحجز.", ...reasons].join(" — "));
        return;
      }
      onBooked();
    } catch { setMessage("تعذّر الاتصال بالخادم. لم يُعتبر الحجز تامًّا؛ حدّث القائمة."); }
    finally { setBusy(false); }
  }
  async function show() {
    setMessage(null);
    try {
      const response = await fetch(`/api/waiting-list?date=${encodeURIComponent(freed.slot.date)}&time=${encodeURIComponent(freed.slot.time)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setMessage(payload?.message ?? "تعذّر تحميل المرشّحين."); return; }
      setCandidates(Array.isArray(payload?.candidates) ? payload.candidates : []);
    } catch { setMessage("تعذّر الاتصال بالخادم."); }
  }
  return (
    <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900" data-testid="freed-slot">
      <p>شغر مكان {freed.slot.date} الساعة <span dir="ltr">{freed.slot.time}</span> — في قائمة الانتظار {freed.count} يصلحون له.</p>
      <div className="mt-2 flex max-w-full flex-wrap gap-2">
        <button type="button" onClick={() => void show()} className="min-h-11 rounded-xl border border-emerald-300 bg-white px-3 text-xs font-bold">اعرض المرشّحين</button>
        <a href="/waiting-list" className="inline-flex min-h-11 items-center text-xs font-bold underline">افتح قائمة الانتظار</a>
      </div>
      {candidates ? (
        <ul className="mt-2 space-y-1 text-xs" aria-label="المرشّحون للمكان الشاغر">
          {candidates.length === 0 ? <li>لم يعد أحدٌ يصلح لهذا المكان.</li> : candidates.map(candidate => (
            <li key={candidate.id} className="flex flex-wrap items-center gap-2">
              <span><span className="font-bold">{candidate.patientName}</span> — {candidate.matchReason}</span>
              {canBook ? <button type="button" disabled={busy} onClick={() => void bookFor(candidate.id)} className="min-h-11 rounded-xl border border-emerald-400 bg-white px-3 text-xs font-bold disabled:opacity-50">احجز له</button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p role="alert" className="mt-1 text-xs text-red-700">{message}</p> : null}
    </div>
  );
}

type Moves = { arrive: boolean; close: boolean; reschedule: boolean; override: boolean };
/** The freed slot after a cancel or no-show: how many waiting entries in your scope fit. */
export interface Freed { count: number; slot: { date: string; time: string } }

export function AppointmentActions({ appointment, moves, onMoved }: { appointment: Appointment; moves: Moves; onMoved: (waiting: Freed | null, arrived?: Appointment, targetDate?: string) => void }) {
  const uid = useId();
  const [cancelling, setCancelling] = useState(false);
  const [moving, setMoving] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function remove() {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/appointments/${appointment.id}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason.trim() || null }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.message) { setMessage(payload?.message ?? "تعذّر حذف الموعد."); return; }
      setCancelling(false); setReason("");
      onMoved(null);
    } catch { setMessage("تعذّر الاتصال بالخادم. حدّث القائمة قبل إعادة المحاولة."); }
    finally { setBusy(false); }
  }
  async function move(action: "arrive" | "cancel" | "no_show") {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/appointments/${appointment.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "cancel" ? { action, reason: reason.trim() || null } : { action }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) { setMessage(payload?.message ?? "تعذّر تنفيذ الإجراء."); return; }
      setCancelling(false); setReason("");
      onMoved(payload?.waiting && typeof payload.waiting.count === "number" ? payload.waiting as Freed : null, action === "arrive" ? appointment : undefined);
    } catch { setMessage("تعذّر الاتصال بالخادم. حدّث القائمة قبل إعادة المحاولة."); }
    finally { setBusy(false); }
  }
  const button = "min-h-11 rounded-xl border px-3 text-xs font-bold disabled:opacity-50";
  return (
    <div className="mt-2 space-y-2">
      <div className="flex max-w-full flex-wrap gap-2">
        {moves.arrive ? <button type="button" disabled={busy} onClick={() => void move("arrive")} className={`${button} border-emerald-300 text-emerald-800`}>وصل</button> : null}
        {moves.close ? <button type="button" disabled={busy} onClick={() => void move("no_show")} className={`${button} border-slate-300 text-navy-800`}>لم يحضر</button> : null}
        {moves.close ? <button type="button" disabled={busy} aria-expanded={cancelling} onClick={() => { setCancelling(current => !current); setMoving(false); }} className={`${button} border-red-200 text-red-800`}>إلغاء الموعد</button> : null}
        {moves.reschedule ? <button type="button" disabled={busy} aria-expanded={moving} onClick={() => { setMoving(current => !current); setCancelling(false); }} className={`${button} border-navy-200 text-navy-800`}>نقل الموعد</button> : null}
      </div>
      {moving ? <RescheduleForm appointment={appointment} canOverride={moves.override} onMoved={target => { setMoving(false); onMoved(null, undefined, target); }} /> : null}
      {cancelling ? (
        <div className="flex max-w-full flex-wrap items-end gap-2">
          <label htmlFor={`${uid}-reason`} className="text-xs font-bold text-navy-900">سبب الإلغاء
            <input id={`${uid}-reason`} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 px-2 text-sm" />
          </label>
          <button type="button" disabled={busy} onClick={() => void move("cancel")} className={`${button} border-red-300 bg-red-50 text-red-800`}>تأكيد الإلغاء</button>
          <button type="button" disabled={busy} onClick={() => void remove()} className={`${button} border-slate-300 text-slate-700`} title="لموعدٍ أُدخل خطأً: يُحذف ويبقى أثره في التدقيق">حذف نهائي (إدخال خاطئ)</button>
        </div>
      ) : null}
      {message ? <p role="alert" className="text-xs text-red-700">{message}</p> : null}
    </div>
  );
}

/** نقلٌ عبر محرّك السعة: السبب إلزامي، والتعارض يُعرض بأسبابه، والتجاوز بسببٍ لمن يملك منحته. */
function RescheduleForm({ appointment, canOverride, onMoved }: { appointment: Appointment; canOverride: boolean; onMoved: (target: string) => void }) {
  const uid = useId();
  const [date, setDate] = useState(appointment.scheduledDate);
  const [time, setTime] = useState(appointment.scheduledTime.slice(0, 5));
  const [reason, setReason] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [transfer, setTransfer] = useState(false);
  const canTransfer = "canOpenPatient" in appointment && appointment.canOpenPatient === true;
  const [refusal, setRefusal] = useState<{ key: string; conflict: Conflict } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const context = useReturnBookingContext({ patientId: appointment.patientId, enabled: canTransfer && transfer, locked: busy });
  const requestKey = JSON.stringify([appointment.id, date, time, transfer, context.fingerprint]);
  const conflict = refusal?.key === requestKey ? refusal.conflict : null;
  async function submit(confirmationToken?: string) {
    if (busy || (transfer && (!canTransfer || !context.ready || !context.isCurrent()))) return;
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/appointments/${appointment.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reschedule", date, time, reason: reason.trim(),
          ...(transfer ? { transferToCurrentResponsibleDoctor: true, ...context.payload } : {}),
          overrideReason: canOverride && conflict?.canOverride ? overrideReason.trim() || null : null, nearbyAppointmentConfirmation: confirmationToken ?? null }),
      });
      const payload = await response.json().catch(() => null);
      if (response.status === 409 && payload?.conflict && Array.isArray(payload.conflict.reasons)) { setRefusal({ key: requestKey, conflict: payload.conflict as Conflict }); return; }
      if (!response.ok || payload?.ok !== true) { if (transfer) context.handleRejection(payload); setMessage(payload?.message ?? "تعذّر نقل الموعد."); return; }
      onMoved(date);
    } catch { setMessage("تعذّر الاتصال بالخادم. لم يُعتبر النقل تامًّا؛ حدّث القائمة."); }
    finally { setBusy(false); }
  }
  const field = "mt-1 block min-h-11 w-full rounded-xl border border-slate-300 px-2 text-sm";
  return (
    <div className="max-w-full rounded-xl border border-navy-200 p-3" data-testid="reschedule-form">
      <div className="grid gap-2 sm:grid-cols-3">
        <label htmlFor={`${uid}-date`} className="text-xs font-bold text-navy-900">التاريخ الجديد
          <input id={`${uid}-date`} type="date" dir="ltr" value={date} disabled={busy} onChange={event => setDate(event.target.value)} className={field} />
        </label>
        <label htmlFor={`${uid}-time`} className="text-xs font-bold text-navy-900">الوقت الجديد
          <input id={`${uid}-time`} type="time" dir="ltr" value={time} disabled={busy} onChange={event => setTime(event.target.value)} className={field} />
        </label>
        <label htmlFor={`${uid}-reason`} className="text-xs font-bold text-navy-900">سبب النقل
          <input id={`${uid}-reason`} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} className={field} />
        </label>
      </div>
      {canTransfer && <label className="mt-2 block text-xs font-bold">
        <input type="checkbox" aria-label="نقل إلى الطبيب المسؤول الحالي" checked={transfer}
          disabled={busy} onChange={event => { setTransfer(event.target.checked); setOverrideReason(""); setRefusal(null); }} />
        نقل إلى الطبيب المسؤول الحالي
      </label>}
      {transfer && context.view}
      {conflict ? (
        <div role="alert" className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="reschedule-conflict">
          <p className="font-bold">{conflict.message}</p>
          {conflict.reasons.length ? <ul className="mt-1 list-inside list-disc text-xs">{conflict.reasons.map(item => <li key={item}>{item}</li>)}</ul> : null}
          {conflict.suggestionMessage ? <p className="mt-1 text-xs">{conflict.suggestionMessage}</p> : null}
          {conflict.kind === "nearby_patient_appointments" && conflict.confirmationToken ? (
            <button type="button" disabled={busy} onClick={() => void submit(conflict.confirmationToken)} className="mt-2 min-h-11 rounded-xl border border-amber-400 bg-white px-3 text-xs font-bold">تأكيد النقل رغم ذلك</button>
          ) : null}
          {conflict.canOverride && canOverride ? (
            <label htmlFor={`${uid}-override`} className="mt-2 block text-xs font-bold">سبب تجاوز السعة (يُسجَّل في التدقيق)
              <input id={`${uid}-override`} value={overrideReason} disabled={busy} onChange={event => setOverrideReason(event.target.value)} className={field} />
            </label>
          ) : <p className="mt-1 text-xs">{conflict.overrideHint}</p>}
        </div>
      ) : null}
      <button type="button" disabled={busy || !date || !time || reason.trim().length < 3 || (transfer && !context.ready)} onClick={() => void submit()} className="mt-2 min-h-11 rounded-xl bg-navy-900 px-4 text-xs font-bold text-white disabled:opacity-50">تأكيد النقل</button>
      {message ? <p role="alert" className="mt-1 text-xs text-red-700">{message}</p> : null}
    </div>
  );
}


interface Conflict { kind?: string; message: string; reasons: string[]; canOverride: boolean; overrideHint: string; suggestionMessage?: string; confirmationToken?: string }

/** Keep the original scheduling controls; a deep link is an ID, never proof or a display label. */
export function BookingForm({ date, doctors, chairs, prefillId, onBooked, onClose }: {
  date: string; doctors: { id: number; name: string }[]; chairs: number; prefillId: number | null;
  onBooked: (target: string) => void; onClose: () => void;
}) {
  const session = useSession();
  const granted = (key: string) => session?.isOwner === true || session?.capabilities?.includes(key) === true;
  const [prefill, setPrefill] = useState<{ id: number; name: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (prefillId === null) return;
    const controller = new AbortController();
    void fetch(`/api/appointments?bookPatient=${prefillId}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const patient = response.ok ? await response.json() : null;
        if (controller.signal.aborted) return;
        if (patient?.id !== prefillId || typeof patient.fullName !== "string" || !patient.fullName.trim()) setFailed(true);
        else setPrefill({ id: patient.id, name: patient.fullName });
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [prefillId]);
  if (!session?.canonical || !granted("appointments.create")) return null;
  if (prefillId !== null && prefill?.id !== prefillId) return (
    <Modal label="حجز موعد" onClose={onClose}>
      <div className="rounded-xl bg-white p-4">
        <p role={failed ? "alert" : "status"}>{failed ? "تعذّر التحقق من ملف المريض. افتح الحجز من الجدول." : "جارٍ التحقق من المريض…"}</p>
        <button type="button" onClick={onClose} className="min-h-11 px-3">إغلاق</button>
      </div>
    </Modal>
  );
  return <QuickAppointmentModal isOpen patientId={prefill?.id} patientName={prefill?.name}
    governedCalendar={{ date, doctors, chairs, onBooked,
      createPatient: granted("patients.create") && (session.isOwner || session.patientScope === "all")
        && (session.isOwner || session.appointmentScope === "all"),
      catalogue: granted("settings.view"), waiting: granted("appointments.edit"),
      override: granted("appointments.override-capacity") }}
    onClose={onClose} onSuccess={() => undefined} />;
}
