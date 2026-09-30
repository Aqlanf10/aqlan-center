"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import type { Visit } from "@/lib/flow";
import type { Appointment } from "@/lib/schedule";
import { GENDER_LABEL, ageFromBirthYear, ageText, type Gender, type Patient } from "@/lib/patient";
import { friendlyDate, friendlyDateLong, friendlyTime, toWhatsAppNumber } from "@/lib/reminders";
import { clinicDateString } from "@/lib/schedule";
import { PatientLedger } from "@/components/PatientLedger";
import { PatientPlans } from "@/components/PatientPlans";
import { shortMinutes } from "@/lib/report";
import { DentalChart } from "@/components/DentalChart";
import { PatientDocuments } from "@/components/PatientDocuments";
import { CephStudies } from "@/components/CephStudies";
import { Prescriptions } from "@/components/Prescriptions";
import { PatientIntake } from "@/components/PatientIntake";
import { PatientOrtho } from "@/components/PatientOrtho";
import { PortalInviteRow } from "@/components/PortalInviteRow";
import { useClinicTimeZone } from "@/components/SettingsProvider";
import { Icon, type IconName } from "@/components/Icon";

interface PatientFile {
  patient: Patient;
  visits: Visit[];
  appointments: Appointment[];
}

const STATUS_LABEL: Record<string, string> = {
  booked: "محجوز", arrived: "وصل", done: "تم", cancelled: "ملغى", no_show: "لم يحضر",
};

function dateOnly(iso: string): string {
  const parsed = new Date(iso);
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
}

type PrimaryTab = "overview" | "clinical" | "today" | "account" | "files";
type ClinicalTab = "chart" | "ortho" | "ceph" | "plans" | "rx";
type FileTab = "gallery" | "documents";

const PRIMARY_TABS: { key: PrimaryTab; label: string; hint: string }[] = [
  { key: "overview", label: "الملخص", hint: "Overview" },
  { key: "clinical", label: "العلاج", hint: "Clinical" },
  { key: "today", label: "الزيارات", hint: "Visits" },
  { key: "account", label: "الحساب", hint: "Financial" },
  { key: "files", label: "الملفات", hint: "Imaging" },
];

const CLINICAL_TABS: { key: ClinicalTab; label: string }[] = [
  { key: "chart", label: "المخطط السني" },
  { key: "ortho", label: "التقويم" },
  { key: "ceph", label: "السيفالو" },
  { key: "plans", label: "خطة العلاج" },
  { key: "rx", label: "الوصفات" },
];

function initialTabs(): { primary: PrimaryTab; clinical: ClinicalTab } {
  if (typeof window === "undefined") return { primary: "overview", clinical: "chart" };
  const requested = new URLSearchParams(window.location.search).get("tab");
  if (requested === "ledger") return { primary: "account", clinical: "chart" };
  if (requested === "documents") return { primary: "files", clinical: "chart" };
  if (requested === "appointments" || requested === "visits") return { primary: "today", clinical: "chart" };
  if (requested && CLINICAL_TABS.some((item) => item.key === requested)) {
    return { primary: "clinical", clinical: requested as ClinicalTab };
  }
  return { primary: "overview", clinical: "chart" };
}

function SummaryCard({
  label, value, note, icon, tone = "sky", onClick,
}: {
  label: string; value: string; note: string; icon: IconName;
  tone?: "sky" | "emerald" | "amber" | "violet";
  onClick?: () => void;
}) {
  const tones = {
    sky: "bg-sky-50 text-sky-700 ring-sky-100",
    emerald: "bg-emerald-50 text-emerald-700 ring-emerald-100",
    amber: "bg-amber-50 text-amber-700 ring-amber-100",
    violet: "bg-violet-50 text-violet-700 ring-violet-100",
  };
  const body = (
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-black text-slate-400">{label}</p>
          <p className="mt-1 truncate text-sm font-black text-slate-950">{value}</p>
          <p className="mt-1 text-[10px] font-semibold leading-5 text-slate-500">{note}</p>
        </div>
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl ring-1 ${tones[tone]}`}>
          <Icon name={icon} className="h-[18px] w-[18px]" />
        </span>
      </div>
  );
  if (!onClick) {
    return <div className="rounded-[22px] border border-slate-200/80 bg-white p-4 shadow-[0_10px_35px_rgba(15,23,42,.04)]">{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full rounded-[22px] border border-slate-200/80 bg-white p-4 text-right shadow-[0_10px_35px_rgba(15,23,42,.04)] transition hover:-translate-y-0.5 hover:border-sky-200 hover:shadow-[0_14px_42px_rgba(15,23,42,.07)]"
    >
      {body}
    </button>
  );
}

export default function PatientFilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const clinicZone = useClinicTimeZone();
  const today = useMemo(() => clinicDateString(new Date(), clinicZone), [clinicZone]);
  const [file, setFile] = useState<PatientFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initial = useMemo(() => initialTabs(), []);
  const [tab, setTab] = useState<PrimaryTab>(initial.primary);
  const [clinicalTab, setClinicalTab] = useState<ClinicalTab>(initial.clinical);
  const [fileTab, setFileTab] = useState<FileTab>("gallery");
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/patients/${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      setFile(payload as PatientFile);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const upcoming = useMemo(() => {
    if (!file) return null;
    return [...file.appointments]
      .filter((a) => a.scheduledDate >= today && (a.status === "booked" || a.status === "arrived"))
      .sort((a, b) => (a.scheduledDate + a.scheduledTime).localeCompare(b.scheduledDate + b.scheduledTime))[0] ?? null;
  }, [file, today]);

  const timeline = useMemo(() => {
    if (!file) return [];
    const events: { key: string; when: string; date: string; title: string; note: string; tone: string }[] = [];
    for (const visit of file.visits) {
      const d = dateOnly(visit.arrivedAt);
      events.push({
        key: `visit-${visit.id}`,
        when: visit.arrivedAt,
        date: friendlyDateLong(d),
        title: visit.status === "done" ? "زيارة مكتملة" : "زيارة مسجّلة",
        note: visit.chair ? `كرسي ${visit.chair}` : "زيارة سريرية",
        tone: "bg-violet-500",
      });
    }
    for (const appointment of file.appointments) {
      events.push({
        key: `appointment-${appointment.id}`,
        when: `${appointment.scheduledDate}T${appointment.scheduledTime}:00`,
        date: `${friendlyDateLong(appointment.scheduledDate)} · ${friendlyTime(appointment.scheduledTime)}`,
        title: `موعد — ${STATUS_LABEL[appointment.status] ?? appointment.status}`,
        note: appointment.appointmentType || `${shortMinutes(appointment.durationMinutes)}`,
        tone: appointment.status === "done" ? "bg-emerald-500" : appointment.status === "no_show" ? "bg-rose-500" : "bg-sky-500",
      });
    }
    return events.sort((a, b) => b.when.localeCompare(a.when)).slice(0, 8);
  }, [file]);

  if (loading && !file) {
    return <main className="mx-auto max-w-6xl p-4"><p className="rounded-3xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-400">جارٍ تحميل ملف المريض…</p></main>;
  }

  if (!file) {
    return (
      <main className="mx-auto max-w-4xl p-4">
        <p role="alert" className="rounded-3xl border border-red-200 bg-red-50 p-6 text-center text-sm text-red-700">{error ?? "لا يوجد مريض بهذا الرقم."}</p>
        <a href="/patients" className="mt-4 block text-center text-sm font-bold text-brand-blue">العودة للمرضى</a>
      </main>
    );
  }

  const patient = file.patient;
  const whatsApp = toWhatsAppNumber(patient.phone);
  const lastVisit = file.visits[0] ?? null;
  const age = ageFromBirthYear(patient.birthYear, today);

  return (
    <main className="mx-auto max-w-[1480px] p-3 pb-24 sm:p-5">
      <section className="sticky top-[76px] z-20 mb-4 rounded-[26px] border border-slate-200/80 bg-white/95 p-4 shadow-[0_14px_44px_rgba(15,23,42,.06)] backdrop-blur-xl max-lg:top-0">
        <div className="flex flex-wrap items-center gap-4">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-[18px] bg-gradient-to-br from-slate-800 to-slate-950 text-sm font-black text-white">
            {patient.fullName.trim().slice(0, 2)}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-black tracking-tight text-slate-950 sm:text-lg">{patient.fullName}</h1>
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[9px] font-black text-emerald-700">ملف نشط</span>
              {patient.medicalAlert ? (
                <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[9px] font-black text-rose-700">
                  {patient.medicalAlert}
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-semibold text-slate-400">
              <span>{patient.patientNumber}</span>
              <span>{GENDER_LABEL[patient.gender]}</span>
              <span>{ageText(age)}</span>
              {patient.phone ? <span dir="ltr">{patient.phone}</span> : null}
              <span>آخر زيارة: {lastVisit ? friendlyDate(dateOnly(lastVisit.arrivedAt)) : "لا توجد"}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a href="/patients" className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-black text-slate-600 hover:bg-slate-50">
              المرضى
            </a>
            {whatsApp ? (
              <a href={`https://wa.me/${whatsApp}`} target="_blank" rel="noopener"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[10px] font-black text-emerald-700">
                واتساب
              </a>
            ) : null}
            <a href={`/print/patient-card/${patient.id}`} target="_blank" rel="noopener"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-black text-slate-600">
              بطاقة المريض
            </a>
            <button onClick={() => setEditing((open) => !open)}
              className="rounded-xl bg-slate-950 px-3.5 py-2 text-[10px] font-black text-white">
              {editing ? "إغلاق التعديل" : "تعديل البيانات"}
            </button>
          </div>
        </div>

        <div className="mt-4 flex gap-1 overflow-x-auto border-t border-slate-100 pt-3">
          {PRIMARY_TABS.map((item) => (
            <button key={item.key} onClick={() => setTab(item.key)}
              className={`min-w-max rounded-xl px-4 py-2 text-right transition ${
                tab === item.key ? "bg-slate-950 text-white shadow-sm" : "text-slate-500 hover:bg-slate-50 hover:text-slate-950"
              }`}>
              <span className="block text-[10px] font-black">{item.label}</span>
              <span className={`mt-0.5 block text-[8px] font-semibold ${tab === item.key ? "text-white/45" : "text-slate-300"}`}>{item.hint}</span>
            </button>
          ))}
        </div>
      </section>

      {error ? (
        <p role="alert" className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      ) : null}

      {editing ? (
        <PatientEditor
          patient={patient}
          onSaved={() => { setEditing(false); void load(); }}
          onError={setError}
        />
      ) : null}

      {tab === "overview" ? (
        <div className="space-y-4">
          {patient.medicalAlert ? (
            <div className="rounded-[22px] border border-rose-200 bg-gradient-to-l from-rose-50 to-white p-4">
              <div className="flex items-center gap-3">
                <span className="grid h-10 w-10 place-items-center rounded-2xl bg-rose-100 text-rose-700">
                  <Icon name="alert" className="h-[18px] w-[18px]" />
                </span>
                <div>
                  <p className="text-[10px] font-black text-rose-700">تنبيه طبي مهم</p>
                  <p className="mt-1 text-xs font-black text-slate-900">{patient.medicalAlert}</p>
                </div>
              </div>
            </div>
          ) : null}

          <PatientIntake patientId={patient.id} />

          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <SummaryCard
              label="الموعد القادم"
              value={upcoming ? `${friendlyDate(upcoming.scheduledDate)} · ${friendlyTime(upcoming.scheduledTime)}` : "لا يوجد موعد"}
              note={upcoming ? `${shortMinutes(upcoming.durationMinutes)} · ${STATUS_LABEL[upcoming.status] ?? upcoming.status}` : "يحتاج تحديد موعد متابعة"}
              icon="calendar"
              onClick={() => setTab("today")}
            />
            <SummaryCard
              label="آخر زيارة"
              value={lastVisit ? friendlyDate(dateOnly(lastVisit.arrivedAt)) : "لا توجد"}
              note={lastVisit?.chair ? `كرسي ${lastVisit.chair}` : "السجل السريري"}
              icon="clock"
              tone="violet"
              onClick={() => setTab("today")}
            />
            <SummaryCard
              label="خطة العلاج"
              value="افتح الخطة"
              note="المراحل والبنود والتكلفة في مساحة العلاج"
              icon="check"
              tone="emerald"
              onClick={() => { setTab("clinical"); setClinicalTab("plans"); }}
            />
            <SummaryCard
              label="الحساب"
              value="كشف موحد"
              note="الفواتير والسندات والرصيد في تبويب الحساب"
              icon="wallet"
              tone="amber"
              onClick={() => setTab("account")}
            />
          </section>

          <div className="grid gap-4 xl:grid-cols-[1.35fr_.8fr]">
            <section className="overflow-hidden rounded-[24px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,.045)]">
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="text-sm font-black text-slate-950">المسار الزمني للمريض</h2>
                <p className="mt-1 text-[10px] font-semibold text-slate-400">المواعيد والزيارات الأحدث بترتيب زمني</p>
              </div>
              {timeline.length === 0 ? (
                <p className="p-6 text-center text-xs font-semibold text-slate-400">لا توجد أحداث بعد.</p>
              ) : (
                <div className="relative px-5 py-2">
                  <span className="absolute bottom-6 right-[29px] top-6 w-px bg-slate-200" />
                  {timeline.map((event) => (
                    <div key={event.key} className="relative flex gap-3 py-3">
                      <span className={`relative z-10 mt-1 h-6 w-6 shrink-0 rounded-[10px] ring-4 ring-white ${event.tone}`} />
                      <div className="min-w-0 flex-1 rounded-2xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="text-[11px] font-black text-slate-900">{event.title}</p>
                          <span className="text-[9px] font-semibold text-slate-400">{event.date}</span>
                        </div>
                        <p className="mt-1 text-[10px] font-semibold text-slate-500">{event.note}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <aside className="space-y-4">
              <section className="rounded-[24px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)]">
                <h2 className="text-xs font-black text-slate-950">بيانات مختصرة</h2>
                <div className="mt-3">
                  <Row label="رقم الجوال" value={patient.phone} ltr />
                  <Row label="رقم بديل" value={patient.altPhone} ltr />
                  <Row label="العنوان" value={patient.address} />
                  <Row label="مسجّل منذ" value={friendlyDateLong(dateOnly(patient.createdAt))} />
                  <Row label="ملاحظة" value={patient.note} />
                </div>
              </section>
              <section className="rounded-[24px] border border-sky-200 bg-gradient-to-br from-sky-50 to-white p-4">
                <p className="text-[10px] font-black text-sky-700">بوابة المريض</p>
                <div className="mt-3"><PortalInviteRow patientNumber={patient.patientNumber} phone={patient.phone} /></div>
              </section>
            </aside>
          </div>
        </div>
      ) : tab === "clinical" ? (
        <div className="space-y-3">
          <div className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5">
            {CLINICAL_TABS.map((item) => (
              <button key={item.key} onClick={() => setClinicalTab(item.key)}
                className={`min-w-max rounded-xl px-3 py-2 text-[10px] font-black transition ${
                  clinicalTab === item.key ? "bg-sky-50 text-sky-700 ring-1 ring-sky-100" : "text-slate-500 hover:bg-slate-50"
                }`}>
                {item.label}
              </button>
            ))}
          </div>
          {clinicalTab === "chart" ? <DentalChart patientId={patient.id} /> : null}
          {clinicalTab === "ortho" ? <PatientOrtho patientId={patient.id} /> : null}
          {clinicalTab === "ceph" ? <CephStudies patientId={patient.id} /> : null}
          {clinicalTab === "plans" ? <PatientPlans patientId={patient.id} /> : null}
          {clinicalTab === "rx" ? <Prescriptions patientId={patient.id} /> : null}
        </div>
      ) : tab === "today" ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="overflow-hidden rounded-[24px] border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="text-sm font-black text-slate-950">المواعيد</h2>
              <p className="mt-1 text-[10px] font-semibold text-slate-400">{file.appointments.length} موعدًا في السجل</p>
            </div>
            {file.appointments.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-400">لا توجد مواعيد.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {file.appointments.map((appointment) => (
                  <div key={appointment.id} className="flex items-center gap-3 px-5 py-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-slate-100 text-[10px] font-black text-slate-600">
                      {friendlyTime(appointment.scheduledTime)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-black text-slate-900">{friendlyDateLong(appointment.scheduledDate)}</p>
                      <p className="mt-1 text-[9px] font-semibold text-slate-400">{shortMinutes(appointment.durationMinutes)} · {appointment.appointmentType || "موعد"}</p>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[9px] font-black text-slate-600">{STATUS_LABEL[appointment.status] ?? appointment.status}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="overflow-hidden rounded-[24px] border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-4">
              <h2 className="text-sm font-black text-slate-950">الزيارات السريرية</h2>
              <p className="mt-1 text-[10px] font-semibold text-slate-400">{file.visits.length} زيارة مسجّلة</p>
            </div>
            {file.visits.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-400">لا توجد زيارات.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {file.visits.map((visit) => (
                  <div key={visit.id} className="flex items-center gap-3 px-5 py-3">
                    <span className={`h-2.5 w-2.5 rounded-full ${visit.status === "done" ? "bg-emerald-500" : "bg-amber-500"}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-black text-slate-900">{friendlyDateLong(dateOnly(visit.arrivedAt))}</p>
                      <p className="mt-1 text-[9px] font-semibold text-slate-400">{visit.chair ? `كرسي ${visit.chair}` : "زيارة سريرية"}</p>
                    </div>
                    <span className="text-[9px] font-black text-slate-500">{visit.status === "done" ? "مكتملة" : "مفتوحة"}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : tab === "account" ? (
        <PatientLedger patientId={patient.id} />
      ) : (
        <div className="space-y-3">
          <div className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5">
            <button
              type="button"
              onClick={() => setFileTab("gallery")}
              className={`min-w-max rounded-xl px-3 py-2 text-[10px] font-black transition ${fileTab === "gallery"
                ? "bg-sky-50 text-sky-700 ring-1 ring-sky-100"
                : "text-slate-500 hover:bg-slate-50"}`}
            >
              الصور والأشعة
            </button>
            <button
              type="button"
              onClick={() => setFileTab("documents")}
              className={`min-w-max rounded-xl px-3 py-2 text-[10px] font-black transition ${fileTab === "documents"
                ? "bg-violet-50 text-violet-700 ring-1 ring-violet-100"
                : "text-slate-500 hover:bg-slate-50"}`}
            >
              المستندات
            </button>
          </div>
          {fileTab === "gallery"
            ? <PatientDocuments patientId={patient.id} mode="imaging" />
            : <PatientDocuments patientId={patient.id} mode="documents" />}
        </div>
      )}
    </main>
  );
}

function Row({ label, value, ltr = false }: { label: string; value: string | null; ltr?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-100 py-2.5 last:border-b-0">
      <span className="shrink-0 text-[10px] font-bold text-slate-400">{label}</span>
      <span className={`text-left text-[11px] ${value ? "font-black text-slate-800" : "text-slate-300"}`} dir={ltr ? "ltr" : undefined}>
        {value || "—"}
      </span>
    </div>
  );
}

function PatientEditor({ patient, onSaved, onError }: {
  patient: Patient;
  onSaved: () => void;
  onError: (message: string | null) => void;
}) {
  const [form, setForm] = useState({
    fullName: patient.fullName,
    phone: patient.phone ?? "",
    altPhone: patient.altPhone ?? "",
    gender: patient.gender,
    birthYear: patient.birthYear ? String(patient.birthYear) : "",
    address: patient.address ?? "",
    medicalAlert: patient.medicalAlert ?? "",
    note: patient.note ?? "",
  });
  const [saving, setSaving] = useState(false);

  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      const response = await fetch(`/api/patients/${patient.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { onError(payload?.message ?? "تعذّر الحفظ."); return; }
      onSaved();
    } catch {
      onError("تعذّر الاتصال بالخادم.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mb-4 rounded-[24px] border border-sky-200 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,.045)]" aria-label="تعديل البيانات">
      <div className="mb-4">
        <h2 className="text-sm font-black text-slate-950">تعديل بيانات المريض</h2>
        <p className="mt-1 text-[10px] font-semibold text-slate-400">البيانات الأساسية والتنبيه الطبي والملاحظة الدائمة</p>
      </div>

      <Field label="الاسم الكامل">
        <input value={form.fullName} onChange={(e) => set("fullName", e.target.value)} className={inputClass} />
      </Field>

      <div className="flex flex-wrap gap-2">
        <Field label="رقم الجوال" className="min-w-[9rem] flex-1">
          <input value={form.phone} onChange={(e) => set("phone", e.target.value)} dir="ltr" inputMode="tel" className={inputClass} />
        </Field>
        <Field label="رقم بديل" className="min-w-[9rem] flex-1">
          <input value={form.altPhone} onChange={(e) => set("altPhone", e.target.value)} dir="ltr" inputMode="tel" className={inputClass} />
        </Field>
        <Field label="سنة الميلاد" className="w-28">
          <input value={form.birthYear} onChange={(e) => set("birthYear", e.target.value)} dir="ltr" inputMode="numeric" className={inputClass} />
        </Field>
      </div>

      <Field label="الجنس">
        <div className="flex gap-2">
          {(["male", "female", "unknown"] as Gender[]).map((option) => (
            <button key={option} type="button" onClick={() => set("gender", option)}
              className={`flex-1 rounded-xl border px-3 py-2 text-sm font-bold ${
                form.gender === option ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-600"
              }`}>
              {GENDER_LABEL[option]}
            </button>
          ))}
        </div>
      </Field>

      <Field label="العنوان">
        <input value={form.address} onChange={(e) => set("address", e.target.value)} className={inputClass} />
      </Field>

      <Field label="تنبيه طبي" hint="يظهر بوضوح أعلى ملف المريض">
        <input value={form.medicalAlert} onChange={(e) => set("medicalAlert", e.target.value)} className={inputClass} />
      </Field>

      <Field label="ملاحظة دائمة" hint="معلومة تشغيلية تُقرأ عند كل مراجعة">
        <textarea value={form.note} onChange={(e) => set("note", e.target.value)} rows={3} maxLength={2000}
          className={`${inputClass} resize-none`} />
      </Field>

      <button onClick={save} disabled={saving}
        className="w-full rounded-2xl bg-slate-950 py-3 text-sm font-extrabold text-white disabled:opacity-50">
        {saving ? "جارٍ الحفظ…" : "حفظ التعديلات"}
      </button>
    </section>
  );
}

const inputClass = "w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-sm outline-none transition focus:border-sky-300 focus:bg-white focus:ring-4 focus:ring-sky-100";

function Field({ label, hint, className = "", children }: {
  label: string; hint?: string; className?: string; children: React.ReactNode;
}) {
  return (
    <label className={`mb-3 block ${className}`}>
      <span className="mb-1 block text-[10px] font-black text-slate-500">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[10px] font-medium text-slate-400">{hint}</span> : null}
    </label>
  );
}
