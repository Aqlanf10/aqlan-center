"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addDays,
  clinicDateString,
  dayLoad,
  type Appointment,
} from "@/lib/schedule";
import { whatsAppLink } from "@/lib/reminders";
import { useChairCount, useClinicTimeZone } from "@/components/SettingsProvider";
import { Icon } from "@/components/Icon";

const DURATIONS = [
  { minutes: 15, label: "15 دقيقة" },
  { minutes: 30, label: "30 دقيقة" },
  { minutes: 45, label: "45 دقيقة" },
  { minutes: 60, label: "60 دقيقة" },
  { minutes: 90, label: "90 دقيقة" },
];

interface Patient { id: number; patientNumber: string; fullName: string; phone: string | null }
interface Doctor { id: number; name: string; isActive: boolean }

const STATUS_LABEL: Record<string, string> = {
  booked: "محجوز", arrived: "وصل", done: "تم", cancelled: "ملغى", no_show: "لم يحضر",
};

const STATUS_STYLE: Record<string, string> = {
  booked: "bg-sky-50 text-sky-700 ring-sky-100",
  arrived: "bg-violet-50 text-violet-700 ring-violet-100",
  done: "bg-emerald-50 text-emerald-700 ring-emerald-100",
  cancelled: "bg-slate-100 text-slate-500 ring-slate-200",
  no_show: "bg-rose-50 text-rose-700 ring-rose-100",
};

type ViewMode = "day" | "week" | "chairs" | "kanban";

function dayLabel(date: string): string {
  const parsed = new Date(date + "T12:00:00");
  return new Intl.DateTimeFormat("ar-YE", { weekday: "short", day: "numeric", month: "short" }).format(parsed);
}

function dateOnlyLabel(date: string): string {
  const parsed = new Date(date + "T12:00:00");
  return new Intl.DateTimeFormat("ar-YE", { day: "numeric", month: "short" }).format(parsed);
}

export default function AppointmentsPage() {
  const CHAIRS = useChairCount();
  const clinicZone = useClinicTimeZone();
  const clinicToday = useMemo(() => clinicDateString(new Date(), clinicZone), [clinicZone]);

  const [date, setDate] = useState(clinicToday);
  const [items, setItems] = useState<Appointment[]>([]);
  const [weekItems, setWeekItems] = useState<Record<string, Appointment[]>>({});
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [weekLoading, setWeekLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<ViewMode>("day");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dragging, setDragging] = useState<Appointment | null>(null);
  const inFlight = useRef(false);

  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Patient[]>([]);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [phone, setPhone] = useState("");
  const [time, setTime] = useState("10:00");
  const [duration, setDuration] = useState(30);
  const [appointmentType, setAppointmentType] = useState("");
  const [chair, setChair] = useState("");
  const [doctorId, setDoctorId] = useState("");

  const weekDates = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(date, index)), [date]);

  const load = useCallback(async (target: string) => {
    setLoading(true);
    try {
      const response = await fetch(`/api/appointments?date=${target}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      setItems(payload as Appointment[]);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadWeek = useCallback(async (dates: string[]) => {
    setWeekLoading(true);
    try {
      const pairs = await Promise.all(dates.map(async (one) => {
        const response = await fetch(`/api/appointments?date=${one}`, { cache: "no-store" });
        if (!response.ok) throw new Error("تعذّر تحميل الأسبوع.");
        return [one, await response.json() as Appointment[]] as const;
      }));
      setWeekItems(Object.fromEntries(pairs));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر تحميل الأسبوع.");
    } finally {
      setWeekLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    await load(date);
    if (view === "week") await loadWeek(weekDates);
  }, [date, load, loadWeek, view, weekDates]);

  useEffect(() => { void load(date); }, [date, load]);

  useEffect(() => {
    if (view === "week") void loadWeek(weekDates);
  }, [view, weekDates, loadWeek]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/parties?kind=doctor", { cache: "no-store" });
        if (!response.ok) return;
        const payload = await response.json();
        setDoctors((Array.isArray(payload) ? payload : []).filter((one: Doctor) => one.isActive));
      } catch {
        // Appointment booking remains usable without doctor assignment.
      }
    })();
  }, []);

  useEffect(() => {
    if (patient || query.trim().length < 2) { setMatches([]); return; }
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/patients?q=${encodeURIComponent(query.trim())}`, { cache: "no-store" });
        if (response.ok) setMatches(await response.json());
      } catch {
        // Keep search unobtrusive on connection hiccups.
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query, patient]);

  const load_ = useMemo(() => dayLoad(items, date, CHAIRS), [items, date, CHAIRS]);

  const filtered = useMemo(() => [...items]
    .filter((item) => statusFilter === "all" || item.status === statusFilter)
    .sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime)), [items, statusFilter]);

  const counts = useMemo(() => ({
    total: items.length,
    booked: items.filter((i) => i.status === "booked").length,
    arrived: items.filter((i) => i.status === "arrived").length,
    done: items.filter((i) => i.status === "done").length,
    noShow: items.filter((i) => i.status === "no_show").length,
  }), [items]);

  const act = useCallback(async (run: () => Promise<Response>, after?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setHint(null);
    try {
      const response = await run();
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        setError(payload?.message ?? "تعذّر تنفيذ الإجراء.");
        if (payload?.suggestionMessage) setHint(payload.suggestionMessage);
        if (payload?.suggestion) setTime(payload.suggestion);
      } else {
        setError(null);
        after?.();
      }
      await refresh();
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [refresh]);

  const book = useCallback(async (event: React.FormEvent) => {
    event.preventDefault();
    let target = patient;
    if (!target) {
      const name = query.trim();
      if (!name) return;
      const response = await fetch("/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: name, phone: phone.trim() }),
      });
      if (!response.ok) { setError("تعذّر إنشاء المريض."); return; }
      target = await response.json();
      setPatient(target);
    }

    await act(() => fetch("/api/appointments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patientId: target!.id,
        date,
        time,
        durationMinutes: duration,
        appointmentType: appointmentType.trim() || null,
        chair: chair || null,
        doctorId: doctorId || null,
      }),
    }), () => {
      setPatient(null);
      setQuery("");
      setPhone("");
      setMatches([]);
      setAppointmentType("");
    });
  }, [act, appointmentType, chair, date, doctorId, duration, patient, phone, query, time]);

  const move = async (item: Appointment, patch: {
    date?: string;
    time?: string;
    chair?: number | null;
    doctorId?: number | null;
    durationMinutes?: number;
  }) => {
    await act(() => fetch(`/api/appointments/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "reschedule",
        date: patch.date ?? item.scheduledDate,
        time: patch.time ?? item.scheduledTime,
        durationMinutes: patch.durationMinutes ?? item.durationMinutes,
        chair: patch.chair === undefined ? item.chair ?? null : patch.chair,
        doctorId: patch.doctorId === undefined ? item.doctorId ?? null : patch.doctorId,
        appointmentType: item.appointmentType ?? null,
      }),
    }));
  };

  const shift = (days: number) => setDate((current) => addDays(current, days));

  const startDrag = (event: React.DragEvent, item: Appointment) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(item.id));
    setDragging(item);
  };

  const allowDrop = (event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  return (
    <main className="mx-auto max-w-[1560px] p-3 pb-24 sm:p-5">
      <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)]">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-black text-sky-700">AGENDA 2.0</p>
            <h1 className="mt-0.5 text-xl font-black tracking-tight text-slate-950">المواعيد</h1>
            <p className="mt-1 text-[10px] font-semibold text-slate-400">يومي · أسبوعي · كراسي · Kanban مع تعيين الطبيب والكرسي فعليًا.</p>
          </div>

          <div className="flex items-center gap-2">
            <button onClick={() => shift(view === "week" ? -7 : -1)} className="grid h-10 w-10 place-items-center rounded-2xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50">
              <Icon name="back" className="h-4 w-4 rotate-180" />
            </button>
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)}
              className="h-10 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-[11px] font-black text-slate-800 outline-none focus:border-sky-300 focus:bg-white" />
            <button onClick={() => shift(view === "week" ? 7 : 1)} className="grid h-10 w-10 place-items-center rounded-2xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50">
              <Icon name="back" className="h-4 w-4" />
            </button>
            {date !== clinicToday ? <button onClick={() => setDate(clinicToday)} className="rounded-2xl bg-slate-950 px-3 py-2.5 text-[10px] font-black text-white">اليوم</button> : null}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="flex rounded-2xl bg-slate-100 p-1">
            {([
              ["day", "اليوم"],
              ["week", "الأسبوع"],
              ["chairs", "الكراسي"],
              ["kanban", "Kanban"],
            ] as [ViewMode, string][]).map(([key, label]) => (
              <button key={key} onClick={() => setView(key)}
                className={`rounded-xl px-3 py-2 text-[9px] font-black transition ${view === key ? "bg-white text-slate-950 shadow-sm" : "text-slate-500"}`}>
                {label}
              </button>
            ))}
          </div>
          <span className="text-[9px] font-semibold text-slate-400">
            اسحب الموعد بين أيام الأسبوع أو بين الكراسي لتغيير التعيين مباشرة.
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <MetricMini label="إجمالي" value={String(counts.total)} note="مواعيد اليوم" tone="slate" />
          <MetricMini label="محجوز" value={String(counts.booked)} note="لم يصل بعد" tone="sky" />
          <MetricMini label="وصل" value={String(counts.arrived)} note="داخل المركز" tone="violet" />
          <MetricMini label="مكتمل" value={String(counts.done)} note="انتهت الزيارة" tone="emerald" />
          <MetricMini label="لم يحضر" value={String(counts.noShow)} note="يحتاج متابعة" tone="rose" />
        </div>

        <div className={`mt-4 rounded-2xl border p-3 ${load_.percent >= 90 ? "border-rose-200 bg-rose-50" : load_.percent >= 70 ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-black">
            <span className="text-slate-700">حِمل اليوم</span>
            <span className="text-slate-500">{load_.booked} موعدًا · {Math.round(load_.bookedMinutes / 60 * 10) / 10} من {Math.round(load_.capacityMinutes / 60)} ساعة كرسي</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-white ring-1 ring-slate-200">
            <div className={`h-full rounded-full ${load_.percent >= 90 ? "bg-rose-500" : load_.percent >= 70 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, load_.percent)}%` }} />
          </div>
        </div>
      </section>

      {error ? <p role="alert" className="mb-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p> : null}
      {hint ? <p className="mb-3 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs font-bold text-sky-800">{hint}</p> : null}

      <div className="grid gap-4 xl:grid-cols-[1.4fr_.6fr]">
        <section className="min-w-0 overflow-hidden rounded-[26px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,.045)]">
          {view === "day" ? (
            <DayView
              items={filtered}
              loading={loading}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              busy={busy}
              act={act}
              startDrag={startDrag}
              onQuickTime={(value) => setTime(value)}
            />
          ) : view === "week" ? (
            <WeekView dates={weekDates} data={weekItems} loading={weekLoading} dragging={dragging} startDrag={startDrag} allowDrop={allowDrop}
              onDropDay={(targetDate) => { if (dragging) void move(dragging, { date: targetDate }); setDragging(null); }} />
          ) : view === "chairs" ? (
            <ChairsView chairs={CHAIRS} items={items} dragging={dragging} startDrag={startDrag} allowDrop={allowDrop}
              onDropChair={(targetChair) => { if (dragging) void move(dragging, { chair: targetChair }); setDragging(null); }} />
          ) : (
            <KanbanView items={items} busy={busy} act={act} startDrag={startDrag} dragging={dragging} allowDrop={allowDrop}
              onDropStatus={(status) => {
                if (!dragging || dragging.status !== "booked") { setDragging(null); return; }
                if (status === "arrived") {
                  void act(() => fetch(`/api/appointments/${dragging.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "arrive" }) }));
                } else if (status === "no_show") {
                  void act(() => fetch(`/api/appointments/${dragging.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "no_show" }) }));
                }
                setDragging(null);
              }} />
          )}
        </section>

        <aside className="space-y-4">
          <form onSubmit={book} className="rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)]">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-2xl bg-slate-950 text-white"><Icon name="plus" className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-black text-slate-950">حجز سريع</h2>
                <p className="mt-0.5 text-[9px] font-semibold text-slate-400">ملف المريض + الوقت + الطبيب + الكرسي</p>
              </div>
            </div>

            <div className="relative mt-4">
              <label className="mb-1 block text-[9px] font-black text-slate-500">المريض</label>
              <input value={patient ? patient.fullName : query} onChange={(event) => { setPatient(null); setQuery(event.target.value); }}
                placeholder="اكتب اسم المريض…" className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold outline-none focus:border-sky-300 focus:bg-white" />
              {matches.length > 0 && !patient ? (
                <ul className="absolute z-30 mt-1 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                  {matches.map((match) => (
                    <li key={match.id}>
                      <button type="button" onClick={() => { setPatient(match); setMatches([]); }}
                        className="w-full px-3 py-2.5 text-right text-xs hover:bg-slate-50">
                        <span className="font-black">{match.fullName}</span><span className="mr-2 text-[9px] text-slate-400">{match.patientNumber}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {!patient ? (
              <label className="mt-3 block">
                <span className="mb-1 block text-[9px] font-black text-slate-500">الهاتف — لمريض جديد</span>
                <input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel"
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs outline-none focus:border-sky-300 focus:bg-white" />
              </label>
            ) : null}

            <label className="mt-3 block">
              <span className="mb-1 block text-[9px] font-black text-slate-500">نوع الموعد</span>
              <input value={appointmentType} onChange={(event) => setAppointmentType(event.target.value)}
                placeholder="شد تقويم، تركيب، علاج عصب…"
                className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs outline-none focus:border-sky-300 focus:bg-white" />
            </label>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <label>
                <span className="mb-1 block text-[9px] font-black text-slate-500">الوقت</span>
                <input type="time" value={time} onChange={(event) => setTime(event.target.value)}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-black outline-none focus:border-sky-300 focus:bg-white" />
              </label>
              <label>
                <span className="mb-1 block text-[9px] font-black text-slate-500">المدة</span>
                <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold outline-none focus:border-sky-300 focus:bg-white">
                  {DURATIONS.map((option) => <option key={option.minutes} value={option.minutes}>{option.label}</option>)}
                </select>
              </label>
              <label>
                <span className="mb-1 block text-[9px] font-black text-slate-500">الطبيب</span>
                <select value={doctorId} onChange={(event) => setDoctorId(event.target.value)}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold outline-none focus:border-sky-300 focus:bg-white">
                  <option value="">غير معيّن</option>
                  {doctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
                </select>
              </label>
              <label>
                <span className="mb-1 block text-[9px] font-black text-slate-500">الكرسي</span>
                <select value={chair} onChange={(event) => setChair(event.target.value)}
                  className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold outline-none focus:border-sky-300 focus:bg-white">
                  <option value="">غير معيّن</option>
                  {Array.from({ length: CHAIRS }, (_, index) => <option key={index + 1} value={index + 1}>كرسي {index + 1}</option>)}
                </select>
              </label>
            </div>

            <button type="submit" disabled={busy || (!patient && !query.trim())}
              className="mt-4 w-full rounded-2xl bg-slate-950 py-3 text-xs font-black text-white disabled:opacity-40">
              تأكيد الحجز
            </button>
          </form>

          <div className="rounded-[24px] border border-sky-200 bg-gradient-to-br from-sky-50 to-white p-4">
            <p className="text-[10px] font-black text-sky-700">تعيين حقيقي لا بصري</p>
            <p className="mt-2 text-[10px] font-bold leading-6 text-slate-600">
              البرنامج يمنع الآن حجز نفس الكرسي أو الطبيب في موعدين متقاطعين، مع بقاء حارس الطاقة الإجمالية للكراسي.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}

function MetricMini({ label, value, note, tone }: { label: string; value: string; note: string; tone: "slate" | "sky" | "violet" | "emerald" | "rose" }) {
  const styles = {
    slate: "border-slate-200 bg-slate-50 text-slate-800",
    sky: "border-sky-100 bg-sky-50 text-sky-800",
    violet: "border-violet-100 bg-violet-50 text-violet-800",
    emerald: "border-emerald-100 bg-emerald-50 text-emerald-800",
    rose: "border-rose-100 bg-rose-50 text-rose-800",
  };
  return <div className={`rounded-2xl border p-3 ${styles[tone]}`}><p className="text-[9px] font-black opacity-60">{label}</p><p className="mt-1 text-lg font-black">{value}</p><p className="mt-1 text-[9px] font-semibold opacity-60">{note}</p></div>;
}

function DayView({
  items, loading, statusFilter, setStatusFilter, busy, act, startDrag, onQuickTime,
}: {
  items: Appointment[];
  loading: boolean;
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  busy: boolean;
  act: (run: () => Promise<Response>, after?: () => void) => Promise<void>;
  startDrag: (event: React.DragEvent, item: Appointment) => void;
  onQuickTime: (time: string) => void;
}) {
  const slots = Array.from({ length: 25 }, (_, index) => {
    const minutes = 9 * 60 + index * 30;
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <p className="text-xs font-black text-slate-900">الجدول اليومي</p>
        <div className="mr-auto flex flex-wrap gap-1">
          {[["all","الكل"],["booked","محجوز"],["arrived","وصل"],["done","تم"],["no_show","لم يحضر"]].map(([key,label]) => (
            <button key={key} onClick={() => setStatusFilter(key)}
              className={`rounded-xl px-2.5 py-1.5 text-[9px] font-black ${statusFilter === key ? "bg-slate-950 text-white" : "border border-slate-200 bg-white text-slate-500"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? <p className="p-10 text-center text-xs text-slate-400">جارٍ التحميل…</p> : (
        <div className="grid max-h-[720px] grid-cols-[64px_1fr] overflow-y-auto">
          {slots.map((slot) => {
            const here = items.filter((item) => item.scheduledTime >= slot && item.scheduledTime < addMinutes(slot, 30));
            return (
              <div key={slot} className="contents">
                <button type="button" onClick={() => onQuickTime(slot)}
                  className="border-b border-l border-slate-100 px-2 py-4 text-[9px] font-black text-slate-400 hover:bg-sky-50 hover:text-sky-700">
                  {slot}
                </button>
                <div className="min-h-[58px] border-b border-slate-100 p-1.5">
                  {here.length === 0 ? (
                    <button type="button" onClick={() => onQuickTime(slot)} className="h-full min-h-[44px] w-full rounded-xl border border-dashed border-transparent text-[9px] font-semibold text-slate-300 hover:border-sky-200 hover:bg-sky-50 hover:text-sky-600">
                      + حجز {slot}
                    </button>
                  ) : (
                    <div className="grid gap-1.5 md:grid-cols-2">
                      {here.map((item) => <CompactAppointment key={item.id} item={item} busy={busy} act={act} startDrag={startDrag} />)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function WeekView({
  dates, data, loading, dragging, startDrag, allowDrop, onDropDay,
}: {
  dates: string[];
  data: Record<string, Appointment[]>;
  loading: boolean;
  dragging: Appointment | null;
  startDrag: (event: React.DragEvent, item: Appointment) => void;
  allowDrop: (event: React.DragEvent) => void;
  onDropDay: (date: string) => void;
}) {
  if (loading && Object.keys(data).length === 0) return <p className="p-10 text-center text-xs text-slate-400">جارٍ تحميل الأسبوع…</p>;
  return (
    <div className="overflow-x-auto p-3">
      <div className="grid min-w-[980px] grid-cols-7 gap-2">
        {dates.map((date) => {
          const list = [...(data[date] ?? [])].sort((a,b) => a.scheduledTime.localeCompare(b.scheduledTime));
          return (
            <section key={date} onDragOver={allowDrop} onDrop={() => onDropDay(date)}
              className={`min-h-[590px] rounded-2xl border p-2 transition ${dragging ? "border-sky-200 bg-sky-50/30" : "border-slate-200 bg-slate-50/50"}`}>
              <div className="mb-2 rounded-xl bg-white px-2 py-2 text-center shadow-sm">
                <p className="text-[10px] font-black text-slate-800">{dayLabel(date)}</p>
                <p className="mt-0.5 text-[8px] font-semibold text-slate-400">{list.length} موعد</p>
              </div>
              <div className="space-y-1.5">
                {list.map((item) => (
                  <div key={item.id} draggable={item.status === "booked"} onDragStart={(event) => startDrag(event, item)}
                    className="cursor-grab rounded-xl border border-slate-200 bg-white p-2 shadow-sm active:cursor-grabbing">
                    <div className="flex items-center justify-between gap-1">
                      <strong className="text-[9px] text-slate-950">{item.scheduledTime}</strong>
                      <span className={`rounded-full px-1.5 py-0.5 text-[7px] font-black ring-1 ${STATUS_STYLE[item.status] ?? STATUS_STYLE.cancelled}`}>{STATUS_LABEL[item.status]}</span>
                    </div>
                    <a href={`/patients/${item.patientId}`} className="mt-1 block truncate text-[9px] font-black text-slate-800">{item.patientName}</a>
                    <p className="mt-1 truncate text-[8px] text-slate-400">{item.doctorName || "بلا طبيب"} · {item.chair ? `كرسي ${item.chair}` : "بلا كرسي"}</p>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ChairsView({
  chairs, items, dragging, startDrag, allowDrop, onDropChair,
}: {
  chairs: number;
  items: Appointment[];
  dragging: Appointment | null;
  startDrag: (event: React.DragEvent, item: Appointment) => void;
  allowDrop: (event: React.DragEvent) => void;
  onDropChair: (chair: number | null) => void;
}) {
  const columns: (number | null)[] = [null, ...Array.from({ length: chairs }, (_, index) => index + 1)];
  return (
    <div className="overflow-x-auto p-3">
      <div className="flex min-w-max gap-2">
        {columns.map((chair) => {
          const list = items.filter((item) => (item.chair ?? null) === chair && item.status !== "cancelled")
            .sort((a,b) => a.scheduledTime.localeCompare(b.scheduledTime));
          return (
            <section key={chair ?? "none"} onDragOver={allowDrop} onDrop={() => onDropChair(chair)}
              className={`w-[230px] min-h-[600px] rounded-2xl border p-2 transition ${dragging ? "border-sky-200 bg-sky-50/30" : "border-slate-200 bg-slate-50/50"}`}>
              <div className="mb-2 flex items-center justify-between rounded-xl bg-white px-3 py-2 shadow-sm">
                <strong className="text-[10px] text-slate-800">{chair ? `كرسي ${chair}` : "غير معيّن"}</strong>
                <span className="text-[8px] font-bold text-slate-400">{list.length}</span>
              </div>
              <div className="space-y-2">
                {list.map((item) => (
                  <div key={item.id} draggable={item.status === "booked"} onDragStart={(event) => startDrag(event, item)}
                    className="cursor-grab rounded-2xl border border-slate-200 bg-white p-3 shadow-sm active:cursor-grabbing">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-[10px] text-slate-950">{item.scheduledTime}</strong>
                      <span className={`rounded-full px-2 py-0.5 text-[8px] font-black ring-1 ${STATUS_STYLE[item.status] ?? STATUS_STYLE.cancelled}`}>{STATUS_LABEL[item.status]}</span>
                    </div>
                    <a href={`/patients/${item.patientId}`} className="mt-2 block truncate text-[10px] font-black text-slate-800">{item.patientName}</a>
                    <p className="mt-1 text-[8px] font-semibold text-slate-400">{item.doctorName || "بلا طبيب"} · {item.durationMinutes} د</p>
                    {item.appointmentType ? <p className="mt-1 truncate text-[8px] text-slate-400">{item.appointmentType}</p> : null}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function KanbanView({
  items, busy, act, startDrag, dragging, allowDrop, onDropStatus,
}: {
  items: Appointment[];
  busy: boolean;
  act: (run: () => Promise<Response>, after?: () => void) => Promise<void>;
  startDrag: (event: React.DragEvent, item: Appointment) => void;
  dragging: Appointment | null;
  allowDrop: (event: React.DragEvent) => void;
  onDropStatus: (status: "arrived" | "no_show") => void;
}) {
  const columns = [
    { status: "booked", label: "محجوز", drop: null, tone: "border-sky-200 bg-sky-50/30" },
    { status: "arrived", label: "وصل / بالانتظار", drop: "arrived" as const, tone: "border-violet-200 bg-violet-50/30" },
    { status: "done", label: "مكتمل", drop: null, tone: "border-emerald-200 bg-emerald-50/30" },
    { status: "no_show", label: "لم يحضر", drop: "no_show" as const, tone: "border-rose-200 bg-rose-50/30" },
  ];
  return (
    <div className="overflow-x-auto p-3">
      <div className="grid min-w-[900px] grid-cols-4 gap-2">
        {columns.map((column) => {
          const list = items.filter((item) => item.status === column.status).sort((a,b)=>a.scheduledTime.localeCompare(b.scheduledTime));
          return (
            <section key={column.status} onDragOver={column.drop ? allowDrop : undefined}
              onDrop={column.drop ? () => onDropStatus(column.drop!) : undefined}
              className={`min-h-[600px] rounded-2xl border p-2 ${column.tone} ${dragging && column.drop ? "ring-2 ring-sky-100" : ""}`}>
              <div className="mb-2 flex items-center justify-between rounded-xl bg-white px-3 py-2 shadow-sm">
                <strong className="text-[10px] text-slate-800">{column.label}</strong><span className="text-[8px] font-bold text-slate-400">{list.length}</span>
              </div>
              <div className="space-y-2">
                {list.map((item) => (
                  <div key={item.id} draggable={item.status === "booked"} onDragStart={(event) => startDrag(event, item)}
                    className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
                    <div className="flex justify-between"><strong className="text-[10px]">{item.scheduledTime}</strong><span className="text-[8px] text-slate-400">{item.durationMinutes} د</span></div>
                    <a href={`/patients/${item.patientId}`} className="mt-2 block truncate text-[10px] font-black text-slate-900">{item.patientName}</a>
                    <p className="mt-1 text-[8px] text-slate-400">{item.doctorName || "بلا طبيب"} · {item.chair ? `كرسي ${item.chair}` : "بلا كرسي"}</p>
                    {item.status === "booked" ? (
                      <div className="mt-2 flex gap-1">
                        <button disabled={busy} onClick={() => void act(() => fetch(`/api/appointments/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "arrive" }) }))}
                          className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 text-[8px] font-black text-white disabled:opacity-40">وصل</button>
                        <button disabled={busy} onClick={() => void act(() => fetch(`/api/appointments/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "no_show" }) }))}
                          className="rounded-lg border border-slate-200 px-2 py-1.5 text-[8px] font-black text-slate-500 disabled:opacity-40">غياب</button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function CompactAppointment({
  item, busy, act, startDrag,
}: {
  item: Appointment;
  busy: boolean;
  act: (run: () => Promise<Response>, after?: () => void) => Promise<void>;
  startDrag: (event: React.DragEvent, item: Appointment) => void;
}) {
  return (
    <div draggable={item.status === "booked"} onDragStart={(event) => startDrag(event, item)}
      className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <a href={`/patients/${item.patientId}`} className="block truncate text-[10px] font-black text-slate-950 hover:text-sky-700">{item.patientName}</a>
          <p className="mt-0.5 truncate text-[8px] font-semibold text-slate-400">
            {item.durationMinutes} د · {item.doctorName || "بلا طبيب"} · {item.chair ? `كرسي ${item.chair}` : "بلا كرسي"}
          </p>
        </div>
        <span className={`rounded-full px-2 py-0.5 text-[8px] font-black ring-1 ${STATUS_STYLE[item.status] ?? STATUS_STYLE.cancelled}`}>{STATUS_LABEL[item.status]}</span>
      </div>
      {item.status === "booked" ? (
        <div className="mt-1.5 flex gap-1">
          <button onClick={() => void act(() => fetch(`/api/appointments/${item.id}`, { method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"arrive"}) }))}
            disabled={busy} className="rounded-lg bg-emerald-600 px-2 py-1 text-[8px] font-black text-white disabled:opacity-40">وصل</button>
          <ReminderButton item={item} onSent={() => act(() => fetch(`/api/appointments/${item.id}`, { method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"reminded"}) }))} />
        </div>
      ) : null}
    </div>
  );
}

function ReminderButton({ item, onSent }: { item: Appointment; onSent: () => void | Promise<void> }) {
  const link = whatsAppLink(item, item.status === "no_show" ? "missed" : "upcoming");
  if (!link) return <span className="rounded-lg bg-slate-100 px-2 py-1 text-[8px] font-bold text-slate-400">بلا رقم</span>;
  const reminded = Boolean(item.reminderSentAt);
  return <a href={link} target="_blank" rel="noopener noreferrer" onClick={() => void onSent()}
    className={`rounded-lg px-2 py-1 text-[8px] font-black ${reminded ? "border border-emerald-200 bg-emerald-50 text-emerald-700" : "bg-[#25D366] text-white"}`}>
    {reminded ? "ذُكّر" : "واتساب"}
  </a>;
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
