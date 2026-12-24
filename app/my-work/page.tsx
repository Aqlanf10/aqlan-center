"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { canonicalMyWorkAccess } from "@/lib/canonical-navigation";
import { DoctorDailyScheduleCard } from "@/components/DoctorDailyScheduleCard";
import { PageHeader } from "@/components/PageHeader";
import {
  MISSED_APPOINTMENT_LABEL, REFERRAL_SPECIALTY_LABEL, REFERRAL_URGENCY_LABEL, WORKFLOW_STATE_LABEL,
  type Referral,
} from "@/lib/referrals";

/**
 * (REF-2) «عملي السريري» — docs/INTERNAL_REFERRAL_WORKFLOW.md §8.
 *
 * قائمةٌ واحدة للطبيب من بياناتٍ قائمة: ما أُحيل إليّ، ومرضاي اليوم مع سياق الإحالة، وما أحلتُه
 * ولم يعد، وما عاد إليّ ولم أطّلع عليه. كل سطرٍ يفتح ملف المريض — والخطوات نفسها هناك.
 */

type Row = Referral & { patientName: string };
interface Feed { toMe: Row[]; sentOpen: Row[]; returnedToMe: Row[] }

function ageDays(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}

function ReferralLine({ row, side, destination }: { row: Row; side: "to" | "from"; destination: string }) {
  const state = row.workflowState ? WORKFLOW_STATE_LABEL[row.workflowState] : "";
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={`/patients/${row.patientId}${destination}`} className="text-sm font-extrabold text-navy-900 hover:underline">
          {row.patientName}
        </a>
        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-700">{state}</span>
      </div>
      <p className="mt-1 text-xs text-slate-700">
        {REFERRAL_SPECIALTY_LABEL[row.toSpecialty]}
        {row.teeth ? <> · الأسنان <span dir="ltr">{row.teeth}</span></> : null}
        {row.urgency !== "routine" ? ` · ${REFERRAL_URGENCY_LABEL[row.urgency]}` : ""}
        {side === "to" ? (row.doctorName ? ` · من ${row.doctorName}` : "") : ` · إلى ${row.toName}`}
        {` · منذ ${ageDays(row.createdAt)} يوم`}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{row.reason}</p>
      {row.appointmentDate ? <p className="mt-1 text-[11px] font-bold text-slate-600">📅 {row.appointmentDate}</p> : null}
      {row.missedAppointment ? (
        <p className="mt-1 text-[11px] font-bold text-amber-700">⚠️ {MISSED_APPOINTMENT_LABEL[row.missedAppointment]} — بانتظار إعادة الحجز</p>
      ) : null}
      {row.procedurePerformed ? <p className="mt-1 text-xs font-bold text-emerald-800">ما أُنجز: {row.procedurePerformed}</p> : null}
      {row.outcomeNote ? <p className="mt-1 text-xs text-slate-600">ملاحظة: {row.outcomeNote}</p> : null}
    </li>
  );
}

function Section({ title, empty, children, count }: { title: string; empty: string; children: React.ReactNode; count: number }) {
  return (
    <section className="mb-5" aria-label={title}>
      <h2 className="mb-2 text-sm font-extrabold text-navy-900">{title} <span className="text-slate-400">({count})</span></h2>
      {count === 0 ? <p className="text-xs text-slate-500">{empty}</p> : <ul className="space-y-2">{children}</ul>}
    </section>
  );
}

export default function MyWorkPage() {
  const session = useSession();
  if (!session) return null; // Loading/signed-out never mounts a legacy feed.
  const governed = session.canonical === true;
  const access = governed ? canonicalMyWorkAccess(session.capabilities, session.isOwner, session)
    : { schedule: true, referrals: true, care: false };
  const destination = governed ? (access.care ? "?tab=treatment&sub=referrals" : "") : "?tab=treatment";
  const owner = JSON.stringify([session?.username, session?.role, governed, session?.linkedClinician,
    session?.appointmentScope, session?.patientScope, session?.isOwner, session?.capabilities]);
  if (!access.schedule && !access.referrals) return null;
  return (
    <main dir="rtl" className="mx-auto max-w-4xl p-4 pb-24">
      <PageHeader title="عملي السريري" subtitle={access.referrals
        ? "الإحالات إليك ومنك، وما عاد إليك" + (access.schedule ? "، وجدول مواعيدك" : "")
        : "جدول مواعيدك"} />
      {access.schedule && <DoctorDailyScheduleCard openArrivedToday={access.care} />}
      {access.referrals && <MyReferrals key={owner} governed={governed} destination={destination} />}
    </main>
  );
}

function MyReferrals({ governed, destination }: { governed: boolean; destination: string }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current: AbortController | undefined;
    const refresh = async () => {
      current?.abort();
      const request = new AbortController();
      current = request;
      setFeed(null);
      setError(null);
      try {
        const response = await fetch("/api/referrals/mine", { cache: "no-store", signal: request.signal });
        const payload = await response.json().catch(() => null) as (Feed & { message?: string; canIssue?: boolean }) | null;
        if (request.signal.aborted) return;
        if (!response.ok || !payload) { setError(payload?.message ?? "تعذّر تحميل عملك السريري."); return; }
        if (governed && payload.canIssue !== true) { setError("تعذّر التحقق من ارتباط الحساب بطبيب."); return; }
        const { toMe, sentOpen, returnedToMe } = payload;
        if (![toMe, sentOpen, returnedToMe].every(rows => Array.isArray(rows) && rows.every(row =>
          row && Number.isSafeInteger(row.id) && row.id > 0 && Number.isSafeInteger(row.patientId) && row.patientId > 0
          && typeof row.patientName === "string"))) {
          setError("تعذّر التحقق من قائمة الإحالات."); return;
        }
        setFeed({ toMe, sentOpen, returnedToMe });
      } catch {
        if (!request.signal.aborted) setError("تعذّر الاتصال بالخادم.");
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
      else { current?.abort(); setFeed(null); }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      current?.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [governed, revision]);

  return (
    <>
      {error ? (
        <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{error} <button type="button" className="font-bold underline" onClick={() => setRevision(value => value + 1)}>إعادة المحاولة</button></p>
      ) : null}
      {!feed && !error ? <p className="text-xs text-slate-400">جارٍ التحميل…</p> : null}
      {feed ? (
        <>
          <Section title="عادت إليك" empty="لا إحالات عادت إليك بانتظار اطّلاعك." count={feed.returnedToMe.length}>
            {feed.returnedToMe.map((row) => <ReferralLine key={row.id} row={row} destination={destination} side="from" />)}
          </Section>
          <Section title="أُحيلت إليك" empty="لا إحالات مفتوحة إليك." count={feed.toMe.length}>
            {feed.toMe.map((row) => <ReferralLine key={row.id} row={row} destination={destination} side="to" />)}
          </Section>
          <Section title="أحلتَها ولم تعد بعد" empty="لا إحالات مفتوحة منك." count={feed.sentOpen.length}>
            {feed.sentOpen.map((row) => <ReferralLine key={row.id} row={row} destination={destination} side="from" />)}
          </Section>
        </>
      ) : null}
    </>
  );
}
