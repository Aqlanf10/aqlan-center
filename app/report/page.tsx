"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useClinicName, useClinicTimeZone } from "@/components/SettingsProvider";
import { friendlyDateLong } from "@/lib/reminders";
import { addDays, clinicDateString, type DayLoad } from "@/lib/schedule";
import { appointmentsCountText, reportText, shortMinutes, type DayReport } from "@/lib/report";
import type { LabSummary } from "@/lib/lab";
import { Icon } from "@/components/Icon";

interface ReportFeed {
  date: string;
  nextDate: string;
  report: DayReport;
  tomorrow: DayLoad;
  lab: LabSummary;
  chairs: number;
}

function Kpi({
  label,
  value,
  note,
  tone = "slate",
}: {
  label: string;
  value: string | number;
  note?: string;
  tone?: "slate" | "sky" | "emerald" | "amber" | "rose" | "violet";
}) {
  const tones = {
    slate: "bg-slate-50 text-slate-950 ring-slate-100",
    sky: "bg-sky-50 text-sky-800 ring-sky-100",
    emerald: "bg-emerald-50 text-emerald-800 ring-emerald-100",
    amber: "bg-amber-50 text-amber-800 ring-amber-100",
    rose: "bg-rose-50 text-rose-800 ring-rose-100",
    violet: "bg-violet-50 text-violet-800 ring-violet-100",
  };
  return (
    <div className="rounded-[22px] border border-slate-200/80 bg-white p-4 shadow-[0_10px_35px_rgba(15,23,42,.035)]">
      <div className={`inline-flex rounded-xl px-2 py-1 text-[9px] font-black ring-1 ${tones[tone]}`}>{label}</div>
      <p className="mt-3 text-xl font-black tracking-tight text-slate-950">{value}</p>
      {note ? <p className="mt-1 text-[9px] font-semibold text-slate-400">{note}</p> : null}
    </div>
  );
}

export default function ReportPage() {
  const clinicName = useClinicName();
  const clinicZone = useClinicTimeZone();
  const today = useMemo(() => clinicDateString(new Date(), clinicZone), [clinicZone]);
  const [date, setDate] = useState(today);
  const [feed, setFeed] = useState<ReportFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (target: string) => {
    setLoading(true);
    try {
      const response = await fetch(`/api/report?date=${target}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      setFeed(payload as ReportFeed);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(date); }, [date, load]);

  const shareLink = useMemo(() => {
    if (!feed) return null;
    const text = reportText({
      clinicName,
      dateText: friendlyDateLong(feed.date),
      report: feed.report,
      tomorrowPercent: feed.tomorrow.percent,
      lateLabOrders: feed.lab.late,
    });
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }, [feed, clinicName]);

  return (
    <main className="mx-auto max-w-[1480px] p-3 pb-24 sm:p-5">
      <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[18px] bg-slate-950 text-white">
            <Icon name="chart" className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-black text-sky-700">REPORT CENTER 2.0</p>
            <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">تقرير التشغيل اليومي</h1>
            <p className="mt-1 text-[10px] font-semibold text-slate-400">
              الحضور والانتظار واستخدام الكراسي وحِمل الغد والمختبر — من نفس محرك التقرير الحالي.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setDate((current) => addDays(current, -1))}
              className="grid h-10 w-10 place-items-center rounded-2xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
              aria-label="اليوم السابق"
            >
              <Icon name="back" className="h-4 w-4 rotate-180" />
            </button>
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              className="h-10 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-[10px] font-black text-slate-700 outline-none focus:border-sky-300 focus:bg-white"
            />
            <button
              onClick={() => setDate((current) => addDays(current, 1))}
              disabled={date >= today}
              className="grid h-10 w-10 place-items-center rounded-2xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 disabled:opacity-30"
              aria-label="اليوم التالي"
            >
              <Icon name="back" className="h-4 w-4" />
            </button>
            {date !== today ? (
              <button onClick={() => setDate(today)} className="rounded-2xl bg-slate-950 px-3 py-2.5 text-[10px] font-black text-white">اليوم</button>
            ) : null}
          </div>
        </div>
      </section>

      {error ? (
        <p role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p>
      ) : null}

      {loading || !feed ? (
        <p className="rounded-[24px] border border-slate-200 bg-white p-10 text-center text-xs font-semibold text-slate-400">جارٍ تجهيز التقرير…</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-black text-slate-950">{friendlyDateLong(feed.date)}</p>
            <div className="flex flex-wrap gap-2">
              <a href="/executive" className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[9px] font-black text-slate-600">
                غرفة القيادة
              </a>
              {shareLink ? (
                <a href={shareLink} target="_blank" rel="noopener"
                  className="rounded-xl bg-emerald-600 px-3 py-2 text-[9px] font-black text-white">
                  إرسال بواتساب
                </a>
              ) : null}
            </div>
          </div>

          <section className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi label="الحضور" value={feed.report.arrived} note="وصلوا للمركز" tone="sky" />
            <Kpi label="مكتمل" value={feed.report.done} note="زيارات مغلقة" tone="emerald" />
            <Kpi label="لم يحضر" value={feed.report.noShow} note="يحتاج متابعة" tone={feed.report.noShow > 0 ? "rose" : "slate"} />
            <Kpi label="متوسط الانتظار" value={shortMinutes(feed.report.averageWaitMinutes)} note="من الوصول حتى الكرسي" tone={feed.report.averageWaitMinutes >= 30 ? "rose" : feed.report.averageWaitMinutes >= 15 ? "amber" : "emerald"} />
            <Kpi label="أطول انتظار" value={shortMinutes(feed.report.longestWaitMinutes)} note="أعلى حالة اليوم" tone={feed.report.longestWaitMinutes >= 45 ? "rose" : feed.report.longestWaitMinutes >= 20 ? "amber" : "slate"} />
            <Kpi label="وقت الكرسي" value={shortMinutes(feed.report.averageChairMinutes)} note="متوسط الجلسة" tone="violet" />
          </section>

          <div className="grid gap-4 xl:grid-cols-[1.25fr_.75fr]">
            <section className="rounded-[26px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,.04)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-black text-sky-700">TOMORROW LOAD</p>
                  <h2 className="mt-1 text-sm font-black text-slate-950">حِمل الغد</h2>
                  <p className="mt-1 text-[9px] font-semibold text-slate-400">{friendlyDateLong(feed.nextDate)} · {feed.chairs} كرسي/كراسي</p>
                </div>
                <span className={`rounded-full px-3 py-1.5 text-[10px] font-black ${
                  feed.tomorrow.percent >= 90 ? "bg-rose-50 text-rose-700"
                    : feed.tomorrow.percent >= 70 ? "bg-amber-50 text-amber-700"
                    : "bg-emerald-50 text-emerald-700"
                }`}>
                  {feed.tomorrow.percent}% · {appointmentsCountText(feed.tomorrow.booked)}
                </span>
              </div>

              <div className="mt-5 h-3 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full transition-all ${
                    feed.tomorrow.percent >= 90 ? "bg-rose-500"
                      : feed.tomorrow.percent >= 70 ? "bg-amber-500"
                      : "bg-emerald-500"
                  }`}
                  style={{ width: `${Math.min(100, feed.tomorrow.percent)}%` }}
                />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <a href="/appointments" className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[9px] font-black text-slate-600">
                  افتح Agenda الغد
                </a>
                {feed.report.unresolved > 0 ? (
                  <a href="/appointments" className="rounded-xl bg-amber-50 px-3 py-2 text-[9px] font-black text-amber-800">
                    مواعيد غير مغلقة: {feed.report.unresolved}
                  </a>
                ) : null}
              </div>
            </section>

            <aside className="rounded-[26px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,.04)]">
              <p className="text-[10px] font-black text-violet-700">LAB INTELLIGENCE</p>
              <h2 className="mt-1 text-sm font-black text-slate-950">المختبر</h2>
              <div className="mt-4 space-y-2">
                <a href="/lab" className={`flex items-center justify-between rounded-2xl px-3 py-3 ${
                  feed.lab.late > 0 ? "bg-rose-50 text-rose-700" : "bg-slate-50 text-slate-600"
                }`}>
                  <span className="text-[10px] font-black">أعمال متأخرة</span>
                  <strong className="text-lg">{feed.lab.late}</strong>
                </a>
                <a href="/lab" className="flex items-center justify-between rounded-2xl bg-slate-50 px-3 py-3 text-slate-600">
                  <span className="text-[10px] font-black">وصلت ولم تُركّب</span>
                  <strong className="text-lg">{feed.lab.waitingFitting}</strong>
                </a>
              </div>
            </aside>
          </div>

          <p className="mt-4 text-center text-[9px] font-semibold leading-5 text-slate-400">
            أرقام التقرير من نفس بيانات التشغيل الفعلية؛ لم نغيّر منطق الحساب، فقط طريقة القراءة واتخاذ القرار.
          </p>
        </>
      )}
    </main>
  );
}
