"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { calledVisits, minutesSince, chairRows, daySummary, firstFreeChair, waitingRows, type Visit, type WaitLevel } from "@/lib/flow";
import { useChairCount, useNumberSetting } from "@/components/SettingsProvider";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { sendGatedMove } from "@/components/today/useChairReadiness";
import { formatMoney, type Currency } from "@/lib/money";
import { ReceptionHandoffs } from "./ReceptionHandoffs";
import { audioAlerts } from "@/lib/audio-alerts";
import { expectedArrivals, lateText } from "@/lib/arrivals";
import { clinicDateString, type Appointment } from "@/lib/schedule";
import { TomorrowCard } from "@/components/TomorrowCard";
import { minutesText, shortMinutes } from "@/lib/report";
import { StatCard as Stat } from "@/components/PageHeader";
import { NO_FILTER, STATUS_FILTER_LABEL, doctorsOfDay, filterAppointments, filterVisits, isFiltered, todayCounters,
  type StatusFilter, type TodayFilter } from "@/lib/today-board";
import { ArrivalPanel } from "../ArrivalPanel";
import { CanonicalDisplayNotice } from "./CanonicalDisplayNotice";
import { CanonicalNextSession } from "../patient/CanonicalNextSession";
import { useSession } from "../SessionProvider";
import { OwnerRecordActionMenu } from "../owner/OwnerRecordActionMenu";

/**
 * قائمة اليوم لجلسة الهوية الموحّدة (M2 slices 11–12).
 *
 * قراءة واحدة: GET /api/visits يعيد زيارات اليوم ضمن نطاق مرضاك فقط، وملاحظة الوصول
 * لمن يملك الملخص التشغيلي. التسجيل والنداء والإجلاس والإنهاء تظهر لمن يملك visits.manage،
 * والخادم يتحقق منها مجددًا في كل حركة (PATCH /api/visits/[id]).
 * المواعيد والتسليم قراءتان مستقلتان داخل نطاق كل منهما.
 */
interface QueueView { visits: (Visit & { note?: string | null })[]; projection: { note: boolean }; canManage: boolean }
interface ReadinessRow {
  visitId: number;
  cleared: { at: string; by: string | null } | null;
  checklist?: { key: string; state: "ok" | "attention" | "info"; label: string }[];
  attention?: number;
  balances?: { currency: Currency; dueMinor: number; warn: boolean }[];
}
interface ReadinessView { requireClearance: boolean; items: ReadinessRow[] }
interface PatientMatch { id: number; patientNumber: string; fullName: string; phone: string | null }

const LEVEL_CLASS: Record<WaitLevel, string> = {
  calm: "border-slate-200 bg-white",
  warning: "border-amber-300 bg-amber-50",
  critical: "border-red-300 bg-red-50",
};
const LEVEL_BADGE: Record<WaitLevel, string> = {
  calm: "bg-slate-100 text-slate-600",
  warning: "bg-amber-200 text-amber-900",
  critical: "bg-red-500 text-white",
};
const POLL_MS = 20_000;
const MOVE_DONE = {
  call: (name: string, chair?: number) => `نُودي على ${name} إلى كرسي ${chair}.`,
  seat: (name: string, chair?: number) => `جلس ${name} على كرسي ${chair}.`,
  call_again: (name: string) => `أُعيد النداء على ${name}.`,
  return: (name: string) => `عاد ${name} إلى الانتظار.`,
  finish: (name: string) => `انتهت زيارة ${name}.`,
  clear: (name: string) => `أُقِرّت جاهزية ${name}.`,
} as const;
/** ساعة الوصول بتوقيت العيادة لا بساعة الجهاز. */
const arrivalTime = (iso: string) => new Date(iso).toLocaleTimeString("ar-YE", { timeZone: CLINIC_ZONE_FALLBACK, hour: "2-digit", minute: "2-digit", hour12: true });

export function CanonicalTodayQueue() {
  const session = useSession();
  if (!session?.canonical) return null;
  return <GovernedBoard key={JSON.stringify([session.username, session.role, session.isOwner, session.capabilities, session.patientScope, session.appointmentScope])} />;
}
function GovernedBoard() {
  const session = useSession();
  const has = (grant: string) => session?.isOwner === true || session?.capabilities?.includes(grant) === true;
  const canReadAppointments = session?.isOwner === true || session?.appointmentScope === "own" || session?.appointmentScope === "all";
  // An own-scope list omits colleagues' occupants. Never infer clinic-wide
  // availability from it: each call is validated against the full queue server-side.
  const seesAllChairs = session?.isOwner === true || session?.patientScope === "all";
  const canBook = has("appointments.create") && canReadAppointments && (session?.isOwner === true || session?.patientScope === "own" || session?.patientScope === "all");
  const canVisit = has("clinical.visits.document") || has("clinical.plans.view") || has("clinical.xrays.view");
  const [filter, setFilter] = useState<TodayFilter>(NO_FILTER);
  const [moveMessage, setMoveMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [justFinished, setJustFinished] = useState<number | null>(null);
  // An appointment can be visible without its file. Only a new, scoped queue
  // read may establish the appointment → visit → patient link after arrival.
  const pendingArrival = useRef<{ id: number; patientId: number } | null>(null);
  const [arrivalPatient, setArrivalPatient] = useState<number | null>(null);
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [expectedFailed, setExpectedFailed] = useState(false);
  const lateTolerance = useNumberSetting("ops.late_tolerance_minutes");
  const previous = useRef<Visit[] | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  function toggleSound() {
    audioAlerts.setEnabled(!soundEnabled);
    setSoundEnabled(!soundEnabled);
    if (!soundEnabled) audioAlerts.playArrival();
  }
  const [view, setView] = useState<QueueView | null>(null);
  const [initialPending, setInitialPending] = useState(true);
  const [readiness, setReadiness] = useState<ReadinessView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const chairCount = useChairCount();
  const thresholds = { warningMinutes: useNumberSetting("ops.wait_warning_minutes"), criticalMinutes: useNumberSetting("ops.wait_critical_minutes") };

  // Every reload (poll, refresh button, after an arrival) bumps the version.
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(current => current + 1), []);
  useEffect(() => {
    let cancelled = false;
    const dropQueue = () => {
      setView(null); setReadiness(null); previous.current = null; pendingArrival.current = null;
      setArrivalPatient(null); setJustFinished(null); setMoveMessage(null);
      setAppointments(null);
    };
    (async () => {
      try {
        const response = await fetch("/api/visits", { cache: "no-store", signal: AbortSignal.timeout(12_000) });
        const payload = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok || !Array.isArray(payload?.visits) || typeof payload.projection?.note !== "boolean" || typeof payload.canManage !== "boolean") {
          dropQueue();
          setError(payload?.message ?? "تعذّر تحميل قائمة اليوم."); return;
        }
        const next: Visit[] = payload.visits;
        if (previous.current) {
          const statuses = new Map(previous.current.map(v => [v.id, v.status]));
          if (next.some(v => !statuses.has(v.id) && v.status === "waiting")) audioAlerts.playArrival();
          else if (next.some(v => statuses.has(v.id) && statuses.get(v.id) !== v.status)) audioAlerts.playStatusChange();
        }
        setSoundEnabled(audioAlerts.isEnabled());
        previous.current = next;
        setView(payload as QueueView);
        const pending = pendingArrival.current;
        pendingArrival.current = null;
        if (!payload.canManage) {
          setMoveMessage(null); setArrivalPatient(null); setJustFinished(null);
        } else if (pending) {
          const linked = next.find(v => v.appointmentId === pending.id && v.patientId === pending.patientId && v.status === "waiting");
          setArrivalPatient(linked?.patientId ?? null);
        } else {
          setArrivalPatient(id => id !== null && next.some(visit => visit.patientId === id) ? id : null);
        }
        setError(null);
        setNow(new Date());
        // الجاهزية قراءةٌ ثانية مستقلة: فشلها لا يُسقط القائمة، ويُخفي الشارات فقط.
        const ready = await fetch("/api/visits/readiness", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!cancelled) setReadiness(ready as ReadinessView | null);
      } catch { if (!cancelled) { dropQueue(); setError("تعذّر الاتصال بالخادم. حدّث القائمة قبل المتابعة."); } }
      finally { if (!cancelled) setInitialPending(false); }
    })();
    return () => { cancelled = true; };
  }, [version]);
  useEffect(() => {
    const timer = window.setInterval(reload, POLL_MS);
    window.addEventListener("focus", reload);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", reload); };
  }, [reload]);

  useEffect(() => {
    if (!canReadAppointments) return;
    const controller = new AbortController();
    const date = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    void fetch(`/api/appointments?date=${date}`, { cache: "no-store", signal: controller.signal })
      .then(r => r.ok ? r.json() : null)
      .then(result => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(result?.appointments)) throw new Error("appointments unavailable");
        setAppointments(result.appointments);
        setExpectedFailed(false);
      }).catch(() => {
        if (!controller.signal.aborted) { setExpectedFailed(true); setAppointments(null); }
      });
    return () => controller.abort();
  }, [version, canReadAppointments]);

  const visits = view?.visits ?? [];
  const shown = filterVisits(visits, filter);
  const shownIds = new Set(shown.map(visit => visit.id));
  const expected = appointments ?? [];
  const shownExpected = filterAppointments(expected, filter);
  const dayDoctors = doctorsOfDay(visits, expected, Array.from(new Map(expected.flatMap(a =>
    a.doctorId && a.doctorName ? [[a.doctorId, { id: a.doctorId, name: a.doctorName }] as const] : [])).values()));
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: CLINIC_ZONE_FALLBACK, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const arrivals = expectedArrivals(shownExpected, clock, lateTolerance);
  const lateCount = arrivals.filter(row => row.late).length;
  const counters = todayCounters(shown, shownExpected, lateCount);
  const done = shown.filter(visit => visit.status === "done").sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
  const showSection = (status: StatusFilter) => filter.status === "all" || filter.status === status;
  const summary = daySummary(chairCount, visits, now);
  const waiting = waitingRows(shown, now, thresholds);
  const called = calledVisits(shown);
  // Use only the refreshed authorized queue, never a retained patient object.
  const followUp = canBook && view?.canManage
    ? visits.find(v => v.id === justFinished && v.status === "done" && v.patientId !== null)
    : undefined;
  // Never mark an occupied chair as free simply because its occupant is filtered out.
  const allChairs = chairRows(chairCount, visits, now);
  const chairs = allChairs.filter(row => {
    if (filter.chair !== null && row.chair !== filter.chair) return false;
    const held = row.occupant ?? row.calledFor;
    return held ? shownIds.has(held.id) : filter.status === "all" && filter.doctor === null;
  });
  const freeChair = firstFreeChair(chairCount, visits);
  const [moving, setMoving] = useState(false);
  /** حركة طابور واحدة: النداء والإجلاس عبر بوابة الجاهزية (سبب طوارئ مكتوب عند المنع). */
  const readinessOf = (visitId: number) => readiness?.items.find(item => item.visitId === visitId) ?? null;
  async function move(visit: Visit, action: "call" | "seat" | "call_again" | "return" | "finish" | "clear", chair?: number) {
    setMoving(true); setMoveMessage(null);
    try {
      const response = action === "call" || action === "seat"
        ? await sendGatedMove(visit.id, { action, chair: chair! })
        : await fetch(`/api/visits/${visit.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setMoveMessage({ ok: false, text: payload?.message ?? "تعذّر تنفيذ الإجراء." }); return; }
      const confirmed = action === "clear" ? payload?.ok === true
        : payload?.id === visit.id && payload.status === ({ call: "called", call_again: "called", seat: "in_chair", return: "waiting", finish: "done" })[action]
          && (chair === undefined || payload.chair === chair);
      if (!confirmed) {
        setMoveMessage({ ok: false, text: "لم تتأكد نتيجة الحركة. راجع القائمة قبل أي محاولة جديدة." }); return;
      }
      if (action === "finish" && canBook && visit.patientId) setJustFinished(visit.id);
      setMoveMessage({ ok: true, text: payload?.warning ?? MOVE_DONE[action](visit.patientName, chair) });
    } catch { setMoveMessage({ ok: false, text: "لم تتأكد نتيجة الحركة. راجع القائمة قبل أي محاولة جديدة." }); }
    finally { setMoving(false); reload(); }
  }
  async function appointmentMove(id: number, name: string, action: "arrive" | "cancel" | "no_show") {
    if (moving || !has("appointments.edit") || (action === "arrive" ? !view?.canManage : !has("appointments.cancel"))) return;
    let reason: string | null = null;
    if (action === "cancel") {
      const typed = window.prompt(`سبب إلغاء موعد ${name} (اختياري):`, "");
      if (typed === null) return;
      reason = typed.trim() || "أُلغي من شاشة اليوم";
    }
    if (action === "no_show" && !window.confirm(`تسجيل عدم حضور ${name}؟`)) return;
    setMoving(true); setMoveMessage(null);
    try {
      const response = await fetch(`/api/appointments/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) { setMoveMessage({ ok: false, text: payload?.message ?? "تعذّر تحديث الموعد." }); return; }
      if (action === "arrive") {
        const target = expected.find(row => row.id === id);
        if (target?.patientId) pendingArrival.current = { id, patientId: target.patientId };
      }
      setMoveMessage({ ok: true, text: `تم تحديث موعد ${name}.` });
    } catch { setMoveMessage({ ok: false, text: "لم يتأكد تحديث الموعد. حدّث القائمة." }); }
    finally { setMoving(false); reload(); }
  }
  const links = (visit: Visit, linkedName = false) => <div className="mt-2 flex flex-wrap gap-3 text-xs font-bold text-navy-800">
    {!linkedName && visit.patientId ? <a className="underline" href={`/patients/${visit.patientId}`}>ملف المريض</a> : null}
    {canVisit ? <a className="underline" href={`/visits/${visit.id}`}>{
      has("clinical.visits.document") && (visit.status === "in_chair" || visit.status === "done")
        ? "التوثيق والإنهاء" : "فتح الزيارة"
    }</a> : null}
  </div>;
  const actionClass = "min-h-11 rounded-xl border border-navy-300 bg-white px-3 text-xs font-bold text-navy-900 disabled:opacity-50";
  const actionButton = (label: string, onClick: () => void) => (
    <button type="button" disabled={moving} onClick={onClick}
      className={actionClass}>{label}</button>
  );
  return (
    <section aria-labelledby="today-queue-title" className="mx-auto max-w-5xl space-y-4 p-4 pb-[calc(7rem+env(safe-area-inset-bottom))] lg:pb-12" aria-busy={initialPending} data-testid="canonical-today-queue">
      <header>
        <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 id="today-queue-title" className="text-xl font-extrabold leading-tight text-navy-900">اليوم</h1>
          <p className="text-xs text-slate-500">من ينتظر، ومنذ متى، وهل الكرسي فارغ</p>
        </div>
          <button
            type="button"
            onClick={toggleSound}
            title={soundEnabled ? "التنبيهات الصوتية مفعلة (انقر لكتم الصوت)" : "التنبيهات الصوتية مكتومة (انقر للتفعيل)"}
            aria-label={soundEnabled ? "كتم التنبيهات الصوتية" : "تفعيل التنبيهات الصوتية"}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
              soundEnabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-slate-100 text-slate-500"
            }`}
          >
            <span>{soundEnabled ? "🔊 صوت التنبيه: مفعّل" : "🔇 صوت التنبيه: مكتوم"}</span>
          </button>
        </div>
        <CanonicalDisplayNotice />
      </header>
      <ReceptionHandoffs>
      <div className="space-y-4">
      {error ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button type="button" onClick={reload} className="underline">تحديث</button></p> : null}
      {view ? (
        <>
      <section className="mb-4 grid grid-cols-3 gap-2" aria-label="ملخص اليوم" data-testid="queue-summary">
        <Stat label="ينتظرون الآن" value={summary.waiting} tone={summary.waiting > 0 ? "warn" : "calm"} />
        <Stat
          label="أطول انتظار"
          value={shortMinutes(summary.longestWaitMinutes)}
          tone={summary.longestWaitMinutes >= 30 ? "bad" : summary.longestWaitMinutes >= 15 ? "warn" : "calm"}
        />
        {seesAllChairs
          ? <Stat label="كراسٍ فارغة" value={summary.freeChairs} tone={summary.freeChairs > 0 && summary.waiting > 0 ? "bad" : "calm"} />
          : <Stat label="كراسٍ ضمن نطاقك الآن" value={allChairs.filter(chair => chair.occupant || chair.calledFor).length} />}
      </section>

      {/* (LIVE-2) مرشّحات الاستقبال وعدّادات اليوم — حالة الزيارة وحالة الموعد كلٌّ من مصدره. */}
      <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-3" aria-label="مرشّحات اليوم">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="الطبيب"
            value={filter.doctor === null ? "" : String(filter.doctor)}
            onChange={(event) => {
              const value = event.target.value;
              setFilter((current) => ({ ...current, doctor: value === "" ? null : value === "none" ? "none" : Number(value) }));
            }}
            className="min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs font-bold text-slate-700"
          >
            <option value="">كل الأطباء</option>
            {dayDoctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
            <option value="none">بلا طبيب محدد</option>
          </select>
          <select
            aria-label="الكرسي"
            value={filter.chair === null ? "" : String(filter.chair)}
            onChange={(event) => setFilter((current) => ({ ...current, chair: event.target.value ? Number(event.target.value) : null }))}
            className="rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs font-bold text-slate-700"
          >
            <option value="">كل الكراسي</option>
            {Array.from({ length: chairCount }, (_, index) => index + 1).map((chair) => (
              <option key={chair} value={chair}>كرسي {chair}</option>
            ))}
          </select>
          <div className="flex flex-wrap gap-1" role="group" aria-label="الحالة">
            {(Object.keys(STATUS_FILTER_LABEL) as StatusFilter[]).map((status) => (
              <button
                key={status}
                type="button"
                aria-pressed={filter.status === status}
                onClick={() => setFilter((current) => ({ ...current, status }))}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                  filter.status === status ? "bg-navy-800 text-white" : "border border-slate-200 bg-white text-slate-600"
                }`}
              >
                {STATUS_FILTER_LABEL[status]}
              </button>
            ))}
          </div>
          {isFiltered(filter) ? (
            <button type="button" onClick={() => setFilter(NO_FILTER)}
              className="mr-auto rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-500">
              إلغاء التصفية
            </button>
          ) : null}
        </div>
        <dl className="mt-3 grid grid-cols-4 gap-1.5 text-center sm:grid-cols-8" aria-label="عدّادات اليوم">
          {([
            ["ينتظر", counters.waiting, "visit"],
            ["نُودي", counters.called, "visit"],
            ["على الكرسي", counters.inChair, "visit"],
            ["أُنجز", counters.done, "visit"],
            ["مواعيد متبقية", counters.expected, "appointment"],
            ["متأخرون", counters.late, "appointment"],
            ["لم يحضر", counters.noShow, "appointment"],
            ["ملغاة", counters.cancelled, "appointment"],
          ] as const).filter(([, , source]) => source === "visit" || appointments !== null).map(([label, value, source]) => (
            <div key={label} className={`rounded-xl px-1 py-1.5 ${source === "visit" ? "bg-slate-50" : "bg-sky-50"}`}
              title={source === "visit" ? "من زيارات اليوم" : "من مواعيد اليوم"}>
              <dt className="text-[10px] font-bold text-slate-500">{label}</dt>
              <dd className="text-base font-extrabold text-navy-900">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {seesAllChairs && summary.freeChairs > 0 && summary.waiting > 0 ? (
        <p className="mb-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">
          كرسي فارغ ومريض ينتظر. أدخِل التالي الآن.
        </p>
      ) : null}

      {canReadAppointments ? <TomorrowCard governed /> : null}
      {expectedFailed ? <p role="alert">تعذّر تحديث مواعيد اليوم.</p> : null}
      {appointments !== null ? (
      <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-4" aria-label="مُنتظَرو اليوم" hidden={filter.status !== "all"}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold">
            مُنتظَرون ({arrivals.length})
            {lateCount > 0 ? (
              <span className="mr-2 rounded-full bg-red-500 px-2 py-0.5 text-xs font-bold text-white">
                {lateCount} متأخّر
              </span>
            ) : null}
          </h2>
          {expectedFailed ? (
            <span className="text-xs font-bold text-amber-700">تعذّر تحديث المواعيد — القائمة قد تكون قديمة</span>
          ) : null}
        </div>
        {arrivals.length === 0 ? (
          <p className="text-sm text-slate-500">لا مواعيد محجوزة متبقّية اليوم.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {arrivals.map((row) => (
              <li
                key={row.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
                  row.late ? "border-red-300 bg-red-50" : "border-slate-200 bg-white"
                }`}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">{row.patientName}</p>
                  <p className="text-xs text-slate-600">
                    {row.scheduledTime}
                    {row.doctorName ? ` · ${row.doctorName}` : ""}
                    {row.late ? ` · ${lateText(row.lateMinutes)}` : ""}
                  </p>
                  {row.labPending ? (
                    <p data-lab-readiness="pending" className="text-xs font-bold text-amber-800">
                      🧪 عمل المختبر لم يصل — راجع قبل إجلاسه
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {row.patientPhone ? (
                    <a
                      href={`tel:${row.patientPhone}`}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
                    >
                      اتصال
                    </a>
                  ) : null}
                  {has("appointments.edit") && view.canManage ? <button type="button" className={actionClass} disabled={moving} onClick={() => void appointmentMove(row.id, row.patientName, "arrive")}>وصل</button> : null}
                  {has("appointments.edit") && has("appointments.cancel") ? <>
                    {<button type="button" className={actionClass} disabled={moving} onClick={() => void appointmentMove(row.id, row.patientName, "no_show")}>لم يحضر</button>}
                    {<button type="button" className={actionClass} disabled={moving} onClick={() => void appointmentMove(row.id, row.patientName, "cancel")}>إلغاء</button>}
                  </> : null}
                  <a
                    href={`/appointments?date=${clinicDateString(now, CLINIC_ZONE_FALLBACK)}`}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-600"
                    title="نقل الموعد من شاشة المواعيد — بفحص السعة والتعارض نفسه"
                  >
                    نقل
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      ) : null}
          {view.canManage ? <ArrivalForm onArrived={id => { setArrivalPatient(id); reload(); }} /> : null}
          {moveMessage ? <p role={moveMessage.ok ? "status" : "alert"} data-testid="move-message" className={`rounded-xl border p-3 text-sm ${moveMessage.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"}`}>{moveMessage.text}</p> : null}
          {followUp?.patientId ? (
            <section className="mb-5 rounded-2xl border-2 border-brand-blue bg-white p-4" aria-label="الجلسة القادمة">
              <h2 className="text-sm font-bold">الجلسة القادمة لـ {followUp.patientName}</h2>
              <CanonicalNextSession key={followUp.id} visitId={followUp.id} patientId={followUp.patientId}
                afterFinish={{ needsPhone: !followUp.patientPhone, onDismiss: () => setJustFinished(null) }} />
            </section>
          ) : null}
          <section hidden={!showSection("in_chair")} aria-labelledby="chairs-title" className="mb-5">
            <h2 id="chairs-title" className="mb-2 text-sm font-bold">الكراسي</h2>
            <ul className="grid gap-2 sm:grid-cols-2">
              {chairs.map(row => (
                <li key={row.chair} data-testid={`chair-${row.chair}`}
                  className={`rounded-2xl border p-4 ${row.occupant ? "border-brand-blue bg-white" : "border-dashed border-slate-300 bg-slate-50"}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500">كرسي {row.chair}</span>
                    {row.occupant ? (
                      <span className="rounded-full bg-brand-blue px-2 py-0.5 text-[11px] font-bold text-white">{shortMinutes(row.busyMinutes)}</span>
                    ) : row.calledFor ? (
                      <span className="text-[11px] font-bold text-brand-orange">محجوز بالنداء</span>
                    ) : seesAllChairs ? <span className="text-[11px] font-bold text-emerald-600">فارغ</span> : null}
                  </div>
                  {row.occupant ? (
                    <>
                      {row.occupant.patientId ? (
                        <a href={`/patients/${row.occupant.patientId}`} className="mt-1 block truncate text-base font-extrabold underline decoration-slate-300 underline-offset-4">
                          {row.occupant.patientName}
                        </a>
                      ) : <p className="mt-1 truncate text-base font-extrabold">{row.occupant.patientName}</p>}
                      {(canVisit || view.canManage) && <div className="mt-3 flex flex-wrap gap-1.5">
                        {canVisit ? <a href={`/visits/${row.occupant.id}`} className="flex-1 rounded-xl bg-navy-900 py-2 text-center text-sm font-bold text-white">
                          {has("clinical.visits.document") ? "وثّق وأغلق" : "فتح الزيارة"}
                        </a> : null}
                        {view.canManage ? <button type="button" onClick={() => void move(row.occupant!, "finish")} disabled={moving}
                          title="يُنهي الجلوس ويحرّر الكرسي فقط، دون توثيق أو توقيع أو فوترة"
                          className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold disabled:opacity-50">أنهِ الجلوس</button> : null}
                      </div>}
                    </>
                  ) : row.calledFor ? (
                    <p className="mt-1 truncate text-sm font-bold text-brand-orange">نُودي على {row.calledFor.patientName} — في الطريق</p>
                  ) : (
                    <p className="mt-1 text-sm text-slate-400">{seesAllChairs ? "لا أحد على هذا الكرسي" : "لا مريض ظاهر ضمن نطاقك"}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {called.length > 0 && showSection("called") ? (
            <section className="mb-5" aria-label="نُودي عليهم">
              <h2 className="mb-2 text-sm font-bold">نُودي عليهم ({called.length})</h2>
              <ul className="space-y-2">
                {called.map(visit => {
                  const elapsed = minutesSince(visit.calledAt, now);
                  return <li key={visit.id} className="rounded-2xl border border-brand-orange bg-orange-50 p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="rounded-full bg-brand-orange px-2.5 py-1 text-xs font-extrabold text-white">كرسي {visit.chair}</span>
                      <div className="min-w-0 flex-1">
                        {visit.patientId ? <a className="block truncate text-base font-extrabold underline decoration-slate-300 underline-offset-4" href={`/patients/${visit.patientId}`}>{visit.patientName}</a>
                          : <p className="truncate text-base font-extrabold">{visit.patientName}</p>}
                        <p className="text-xs text-slate-500">{elapsed === 0 ? "نُودي الآن" : `مضى على النداء ${minutesText(elapsed)}`}</p>
                        <ReadinessBadge row={readinessOf(visit.id)} />
                      </div>
                      {view.canManage ? <div className="flex flex-wrap gap-1.5">
                        {visit.chair && actionButton("دخل الكرسي", () => void move(visit, "seat", visit.chair!))}
                        {actionButton("إعادة النداء", () => void move(visit, "call_again"))}
                        {actionButton("لم يستجب", () => void move(visit, "return"))}
                        {readiness && !readinessOf(visit.id)?.cleared && actionButton("أقِرّ الجاهزية", () => void move(visit, "clear"))}
                      </div> : null}
                    </div>
                  </li>;
                })}
              </ul>
            </section>
          ) : null}
          <section hidden={!showSection("waiting")} aria-labelledby="waiting-title" className="space-y-2">
            <h2 id="waiting-title" className="text-sm font-bold text-navy-900">قائمة الانتظار ({waiting.length})</h2>
            {waiting.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">لا أحد ينتظر الآن.</p> : (
              <ul className="space-y-2" data-testid="waiting-list">
                {waiting.map(row => (
                  <li key={row.visit.id} className={`rounded-2xl border p-3 ${LEVEL_CLASS[row.level]}`}>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-extrabold ${LEVEL_BADGE[row.level]}`}
                        title={`وصل ${arrivalTime(row.visit.arrivedAt)}`}>{shortMinutes(row.waitedMinutes)}</span>
                      <div className="min-w-[9rem] flex-1">
                        {row.visit.patientId
                          ? <a className="block truncate text-base font-extrabold underline decoration-slate-300 underline-offset-4" href={`/patients/${row.visit.patientId}`}>{row.visit.patientName}</a>
                          : <p className="truncate text-base font-extrabold">{row.visit.patientName}</p>}
                        {row.visit.patientPhone ? <p className="text-xs text-slate-500" dir="ltr">{row.visit.patientPhone}</p> : null}
                        {view.projection.note && row.visit.note ? <p className="mt-1 break-words text-xs text-slate-700">{row.visit.note}</p> : null}
                        <ReadinessBadge row={readinessOf(row.visit.id)} />
                        {canVisit ? links(row.visit, true) : null}
                      </div>
                      <div className="flex max-w-full flex-wrap items-center gap-1.5">
                        {view.canManage ? allChairs.map(chair => (
                          <button type="button" key={chair.chair}
                            aria-label={`نداء إلى كرسي ${chair.chair}`}
                            disabled={moving || Boolean(chair.occupant) || Boolean(chair.calledFor)}
                            onClick={() => void move(row.visit, "call", chair.chair)}
                            className="rounded-xl bg-brand-orange px-3 py-2 text-xs font-bold text-white disabled:opacity-30">
                            نادِ · كرسي {chair.chair}
                          </button>
                        )) : null}
                        {view.canManage && readiness && !readinessOf(row.visit.id)?.cleared && actionButton("أقِرّ الجاهزية", () => void move(row.visit, "clear"))}
                        {view.canManage && seesAllChairs && freeChair !== null && actionButton(`إجلاس على كرسي ${freeChair}`, () => void move(row.visit, "seat", freeChair))}
                        <OwnerRecordActionMenu
                          entityKind="visit"
                          entityId={row.visit.id}
                          entityLabel={`${row.visit.patientName} (زيارة #${row.visit.id})`}
                          onCompleted={reload}
                        />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {filter.status === "done" ? <section aria-label="أُنجز اليوم" className="space-y-2">
            <h2 className="text-sm font-bold text-navy-900">أُنجز اليوم ({done.length})</h2>
            {done.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">لا زيارات منتهية بعد.</p> : null}
            {done.map(visit => <div key={visit.id} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3">
              <p className="mb-2 text-sm font-bold text-navy-900">{visit.patientName}
                {visit.chair ? <span className="mr-2 text-xs font-normal text-slate-500">كرسي {visit.chair}</span> : null}
              </p>
              {links(visit)}
              {canBook && visit.patientId && visit.id !== followUp?.id ? <CanonicalNextSession visitId={visit.id} patientId={visit.patientId} /> : null}
            </div>)}
          </section> : null}
          <p className="mt-6 text-center text-[11px] text-slate-400" data-testid="today-footer">
            {seesAllChairs ? (freeChair !== null ? `الكرسي ${freeChair} جاهز · ` : "كل الكراسي مشغولة · ") : null}
            أُنجز اليوم: {summary.done}
          </p>
          {readiness?.requireClearance ? <p className="text-xs text-slate-600">إعداد المركز يمنع النداء قبل إقرار الجاهزية إلا طوارئ بسببٍ مكتوب.</p> : null}
        </>
      ) : error ? null : <p role="status" className="text-sm text-slate-600">جارٍ تحميل قائمة اليوم…</p>}
      </div>
      </ReceptionHandoffs>
      {view?.canManage && arrivalPatient !== null && <ArrivalPanel key={arrivalPatient} governed patientId={arrivalPatient} onClose={() => { setArrivalPatient(null); reload(); }} />}
    </section>
  );
}

/** جاهزية الكرسي كما أسقطها الخادم: القائمة لمن يملك الملخص أو الصلاحية السريرية، والرصيد لمن يرى الحساب. */
function ReadinessBadge({ row }: { row: ReadinessRow | null }) {
  if (!row) return null;
  return (
    <div className="mt-2 space-y-1 text-xs" data-testid={`readiness-${row.visitId}`}>
      <p className={`font-bold ${row.cleared ? "text-emerald-700" : "text-amber-800"}`}>
        {row.cleared ? `جاهز — أقرّه ${row.cleared.by ?? ""}` : row.attention ? `يحتاج اطلاعًا (${row.attention})` : "لم تُقَرّ الجاهزية"}
      </p>
      {row.checklist?.length ? (
        <ul className="list-inside list-disc text-slate-700">
          {row.checklist.map(item => <li key={item.key} className={item.state === "attention" ? "text-amber-800" : ""}>{item.label}</li>)}
        </ul>
      ) : null}
      {row.balances?.length ? (
        <p className="text-slate-700">المستحق: {row.balances.map(line => <span key={line.currency} className={line.warn ? "font-bold text-red-700" : ""}>{formatMoney(line.dueMinor, line.currency)} </span>)}</p>
      ) : null}
    </div>
  );
}

/** تسجيل الوصول: ملفٌّ من البحث (ضمن نطاقك) أو اسمٌ حر لمريضٍ بلا ملف. */
function ArrivalForm({ onArrived }: { onArrived: (id: number | null) => void }) {
  const uid = useId();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [matches, setMatches] = useState<PatientMatch[]>([]);
  const [picked, setPicked] = useState<PatientMatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const term = name.trim();
    if (picked || term.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/patients?q=${encodeURIComponent(term)}`, { cache: "no-store", signal: controller.signal })
        .then(response => response.ok ? response.json() : [])
        .then((rows: PatientMatch[]) => { if (!controller.signal.aborted) setMatches(Array.isArray(rows) ? rows.slice(0, 5) : []); })
        .catch(() => undefined);
    }, 250);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [name, picked]);

  async function arrive() {
    if (busy || !(picked || name.trim())) return;
    setBusy(true); setMessage(null);
    try {
      const body = picked
        ? { patientId: picked.id, patientName: picked.fullName, patientPhone: picked.phone ?? "", note }
        : { patientName: name, patientPhone: phone, note };
      const response = await fetch("/api/visits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setMessage({ ok: false, text: payload?.message ?? "تعذّر تسجيل المريض." }); return; }
      if (!Number.isSafeInteger(payload?.id) || payload.id <= 0 || payload.status !== "waiting" ||
        typeof payload.patientName !== "string" || (payload.patientId ?? null) !== (picked?.id ?? null)) {
        setMessage({ ok: false, text: "لم تتأكد نتيجة الوصول. راجع القائمة قبل أي محاولة جديدة." });
        onArrived(null); return;
      }
      setMessage({ ok: true, text: `سُجّل وصول ${payload.patientName}.` });
      setName(""); setPhone(""); setNote(""); setPicked(null); setMatches([]);
      onArrived(picked && payload?.patientId === picked.id ? picked.id : null);
    } catch { setMessage({ ok: false, text: "لم تتأكد نتيجة الوصول. راجع القائمة قبل أي محاولة جديدة." }); onArrived(null); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={event => { event.preventDefault(); void arrive(); }} aria-labelledby={`${uid}-title`}
      className="mb-6 scroll-mb-28 rounded-2xl border border-slate-200 bg-white p-4" data-testid="arrival-form">
      <h2 id={`${uid}-title`} className="mb-3 text-sm font-bold">وصل مريض</h2>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <input aria-label="اسم المريض" placeholder="اسم المريض" autoComplete="off" value={picked ? picked.fullName : name} disabled={busy}
          onChange={event => { setPicked(null); setMatches([]); setName(event.target.value); }}
          className="min-h-11 w-full min-w-0 sm:min-w-[180px] sm:flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-blue" />
        <div className="flex gap-2 sm:contents">
          <input aria-label="هاتف المريض" placeholder="الهاتف (اختياري)" inputMode="tel" autoComplete="off"
            value={picked ? picked.phone ?? "" : phone} disabled={busy || !!picked} onChange={event => setPhone(event.target.value)}
            className="min-h-11 min-w-0 flex-1 sm:w-40 sm:flex-none rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-blue" />
          <button type="submit" disabled={busy || !(picked || name.trim())}
            className="min-h-11 shrink-0 rounded-xl bg-brand-orange px-5 py-2 text-sm font-bold text-white disabled:opacity-50">وصل</button>
        </div>
      </div>
      {picked ? (
        <p className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
          <span>مربوط بملف {picked.patientNumber}</span>
          <button type="button" disabled={busy} onClick={() => setPicked(null)}
            className="mr-auto rounded-lg border border-emerald-300 bg-white px-2 py-0.5 font-bold text-emerald-700">فكّ الربط</button>
        </p>
      ) : matches.length > 0 ? (
        <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-2">
          <p className="mb-1 text-[11px] font-bold text-slate-500">ملفّات مطابقة — اختر ملفّه إن كان مسجّلًا، فلا يُنشأ له ملفٌ ثانٍ:</p>
          <ul aria-label="ملفات مطابقة" className="flex flex-wrap gap-1.5">
            {matches.map(match => (
              <li key={match.id}>
                <button type="button" disabled={busy} onClick={() => { setPicked(match); setMatches([]); }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-navy-800">
                  {match.fullName}
                  <span className="mr-1.5 font-normal text-slate-500">{match.patientNumber}{match.phone ? ` · ${match.phone}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {picked || name.trim() || note ? <input aria-label="ملاحظة" placeholder="ملاحظة (اختياري)" maxLength={300} value={note}
        disabled={busy} onChange={event => setNote(event.target.value)}
        className="mt-2 block min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-brand-blue" /> : null}
      {message ? <p role={message.ok ? "status" : "alert"} className={`mt-2 text-sm ${message.ok ? "text-emerald-700" : "text-red-700"}`}>{message.text}</p> : null}
    </form>
  );
}
