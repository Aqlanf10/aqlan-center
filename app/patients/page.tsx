"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { GENDER_LABEL, type Gender } from "@/lib/patient";
import { MATCH_LABEL, type DuplicateMatch } from "@/lib/duplicates";
import { Icon } from "@/components/Icon";

interface PatientSummary {
  id: number;
  patientNumber: string;
  fullName: string;
  phone: string | null;
  medicalAlert: string | null;
}

interface PageResult { rows: PatientSummary[]; total: number; page: number; pageSize: number }
type PatientFilter = "all" | "alerts" | "missing_phone";

export default function PatientsPage() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PatientSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [browsing, setBrowsing] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<PatientFilter>("all");

  const load = useCallback(async (term: string, targetPage: number) => {
    setLoading(true);
    try {
      const url = term.trim().length >= 2
        ? `/api/patients?q=${encodeURIComponent(term.trim())}`
        : `/api/patients?page=${targetPage}`;
      const response = await fetch(url, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      if (Array.isArray(payload)) {
        setResults(payload as PatientSummary[]);
        setBrowsing(false);
      } else {
        const result = payload as PageResult;
        setResults(result.rows);
        setTotal(result.total);
        setPageSize(result.pageSize);
        setBrowsing(true);
      }
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void load(query, page); }, 300);
    return () => clearTimeout(timer);
  }, [query, page, load]);

  const visible = useMemo(() => {
    return results.filter((patient) =>
      filter === "alerts" ? Boolean(patient.medicalAlert)
        : filter === "missing_phone" ? !patient.phone
        : true);
  }, [results, filter]);

  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const alertCount = results.filter((patient) => patient.medicalAlert).length;
  const missingPhoneCount = results.filter((patient) => !patient.phone).length;

  return (
    <main className="mx-auto max-w-[1320px] p-3 pb-24 sm:p-5">
      <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-black text-sky-700">PATIENT DIRECTORY</p>
            <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">المرضى</h1>
            <p className="mt-1 text-[10px] font-semibold text-slate-400">
              {browsing && total > 0 ? `${total} مريضًا مسجّلًا` : "ابحث بالاسم أو رقم الجوال أو رقم الملف"}
            </p>
          </div>
          <button
            onClick={() => setAdding((open) => !open)}
            className={`inline-flex items-center gap-2 rounded-2xl px-4 py-2.5 text-[11px] font-black transition ${
              adding ? "border border-slate-200 bg-white text-slate-600" : "bg-slate-950 text-white shadow-lg shadow-slate-950/10"
            }`}
          >
            <Icon name={adding ? "back" : "plus"} className="h-4 w-4" />
            {adding ? "إغلاق" : "مريض جديد"}
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="relative">
            <Icon name="search" className="absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => { setQuery(event.target.value); setPage(0); }}
              placeholder="ابحث باسم المريض، رقم الملف أو الجوال…"
              aria-label="بحث عن مريض"
              className="h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 pr-11 pl-4 text-sm font-semibold text-slate-800 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-4 focus:ring-sky-100"
            />
          </div>
          <div className="flex gap-1 rounded-2xl bg-slate-100 p-1">
            {([
              ["all", "الكل"],
              ["alerts", `تنبيهات ${alertCount ? `(${alertCount})` : ""}`],
              ["missing_phone", `بلا جوال ${missingPhoneCount ? `(${missingPhoneCount})` : ""}`],
            ] as [PatientFilter, string][]).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFilter(key)}
                className={`rounded-xl px-3 py-2 text-[9px] font-black transition ${
                  filter === key ? "bg-white text-slate-950 shadow-sm" : "text-slate-500"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {adding ? (
        <NewPatientForm
          onCreated={(patient) => { window.location.href = `/patients/${patient.id}`; }}
          onCancel={() => setAdding(false)}
        />
      ) : null}

      {error ? (
        <p role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p>
      ) : null}

      {loading && results.length === 0 ? (
        <p className="rounded-[24px] border border-slate-200 bg-white p-10 text-center text-xs font-semibold text-slate-400">جارٍ تحميل المرضى…</p>
      ) : visible.length === 0 ? (
        <div className="rounded-[24px] border border-slate-200 bg-white p-10 text-center">
          <Icon name="user" className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-3 text-xs font-black text-slate-500">
            {query.trim() ? "لا يوجد مريض مطابق للبحث والتصفية." : "لا توجد سجلات في هذه التصفية."}
          </p>
        </div>
      ) : (
        <section className="overflow-hidden rounded-[26px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,.04)]">
          <div className="hidden grid-cols-[1.45fr_.7fr_.6fr_.45fr] gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3 text-[9px] font-black text-slate-400 sm:grid">
            <span>المريض</span>
            <span>التواصل</span>
            <span>الحالة</span>
            <span className="text-left">رقم الملف</span>
          </div>
          <ul className="divide-y divide-slate-100">
            {visible.map((patient) => (
              <li key={patient.id}>
                <a
                  href={`/patients/${patient.id}`}
                  className="group grid gap-3 px-4 py-3.5 transition hover:bg-sky-50/40 sm:grid-cols-[1.45fr_.7fr_.6fr_.45fr] sm:items-center sm:px-5"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-slate-100 text-[10px] font-black text-slate-600 transition group-hover:bg-sky-100 group-hover:text-sky-700">
                      {patient.fullName.trim().slice(0, 2)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[12px] font-black text-slate-950">{patient.fullName}</span>
                      <span className="mt-0.5 block text-[9px] font-semibold text-slate-400">فتح مساحة المريض</span>
                    </span>
                  </span>

                  <span>
                    {patient.phone ? (
                      <span className="text-[10px] font-bold text-slate-600" dir="ltr">{patient.phone}</span>
                    ) : (
                      <span className="rounded-full bg-amber-50 px-2 py-1 text-[9px] font-black text-amber-700">بلا جوال</span>
                    )}
                  </span>

                  <span>
                    {patient.medicalAlert ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2.5 py-1 text-[9px] font-black text-rose-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                        {patient.medicalAlert}
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[9px] font-black text-emerald-700">لا تنبيه مسجّل</span>
                    )}
                  </span>

                  <span className="text-left text-[10px] font-black text-slate-400">{patient.patientNumber}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {browsing && lastPage > 0 ? (
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            onClick={() => setPage((current) => Math.max(0, current - 1))}
            disabled={page === 0}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-2 text-[10px] font-black text-slate-600 disabled:opacity-40"
          >
            السابق
          </button>
          <span className="text-[10px] font-black text-slate-400">صفحة {page + 1} من {lastPage + 1}</span>
          <button
            onClick={() => setPage((current) => Math.min(lastPage, current + 1))}
            disabled={page >= lastPage}
            className="rounded-2xl border border-slate-200 bg-white px-4 py-2 text-[10px] font-black text-slate-600 disabled:opacity-40"
          >
            التالي
          </button>
        </div>
      ) : null}
    </main>
  );
}

function NewPatientForm({ onCreated, onCancel }: {
  onCreated: (patient: { id: number }) => void;
  onCancel: () => void;
}) {
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [gender, setGender] = useState<Gender>("unknown");
  const [birthYear, setBirthYear] = useState("");
  const [medicalAlert, setMedicalAlert] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([]);

  const send = async (confirmDuplicate: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, phone, gender, birthYear, medicalAlert, confirmDuplicate }),
      });
      const payload = await response.json().catch(() => null);
      if (response.status === 409 && Array.isArray(payload?.duplicates)) {
        setDuplicates(payload.duplicates as DuplicateMatch[]);
        setError(payload?.message ?? null);
        return;
      }
      if (!response.ok) { setError(payload?.message ?? "تعذّر الحفظ."); return; }
      onCreated(payload as { id: number });
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setDuplicates([]);
    void send(false);
  };

  return (
    <form onSubmit={submit} className="mb-4 rounded-[26px] border border-sky-200 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.04)] sm:p-5">
      <div className="mb-4">
        <p className="text-[10px] font-black text-sky-700">NEW PATIENT</p>
        <h2 className="mt-1 text-sm font-black text-slate-950">تسجيل مريض جديد</h2>
        <p className="mt-1 text-[9px] font-semibold text-slate-400">الحد الأدنى الآن، وبقية الملف يُستكمل داخل مساحة المريض.</p>
      </div>

      {duplicates.length > 0 ? (
        <div className="mb-4 rounded-2xl border-2 border-amber-300 bg-amber-50 p-3">
          <p className="mb-2 text-xs font-black text-amber-900">{error ?? "قد يكون هذا المريض مسجّلًا سلفًا."}</p>
          <ul className="mb-3 space-y-1.5">
            {duplicates.map((match) => (
              <li key={match.patient.id}>
                <a href={`/patients/${match.patient.id}`} target="_blank" rel="noopener"
                  className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 text-xs hover:bg-slate-50">
                  <span className="font-black text-slate-900">{match.patient.fullName}</span>
                  <span className="font-semibold text-slate-400 ltr-nums">{match.patient.patientNumber}</span>
                  {match.patient.phone ? <span className="font-semibold text-slate-400 ltr-nums">{match.patient.phone}</span> : null}
                  <span className="mr-auto rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-black text-amber-900">
                    {MATCH_LABEL[match.reason]}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void send(true)} disabled={busy}
              className="rounded-xl bg-amber-500 px-4 py-2 text-[10px] font-black text-white disabled:opacity-40">
              ليس أحدهم — أنشئ ملفًا جديدًا
            </button>
            <button type="button" onClick={() => { setDuplicates([]); setError(null); }}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[10px] font-black text-slate-600">
              تراجع
            </button>
          </div>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="sm:col-span-2">
          <span className="mb-1 block text-[9px] font-black text-slate-500">الاسم الكامل</span>
          <input value={fullName} onChange={(event) => setFullName(event.target.value)}
            autoFocus className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:border-sky-300 focus:bg-white focus:ring-4 focus:ring-sky-100" />
        </label>
        <label>
          <span className="mb-1 block text-[9px] font-black text-slate-500">رقم الجوال</span>
          <input value={phone} onChange={(event) => setPhone(event.target.value)} dir="ltr" inputMode="tel"
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:border-sky-300 focus:bg-white" />
        </label>
        <label>
          <span className="mb-1 block text-[9px] font-black text-slate-500">سنة الميلاد</span>
          <input value={birthYear} onChange={(event) => setBirthYear(event.target.value)} dir="ltr" inputMode="numeric"
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:border-sky-300 focus:bg-white" />
        </label>
      </div>

      <div className="mt-3">
        <span className="mb-1 block text-[9px] font-black text-slate-500">الجنس</span>
        <div className="flex gap-2">
          {(["male", "female", "unknown"] as Gender[]).map((option) => (
            <button key={option} type="button" onClick={() => setGender(option)}
              className={`flex-1 rounded-xl border px-3 py-2 text-[10px] font-black ${
                gender === option ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-600"
              }`}>
              {GENDER_LABEL[option]}
            </button>
          ))}
        </div>
      </div>

      <label className="mt-3 block">
        <span className="mb-1 block text-[9px] font-black text-slate-500">تنبيه طبي</span>
        <input value={medicalAlert} onChange={(event) => setMedicalAlert(event.target.value)}
          placeholder="حساسية، سكري، مميعات دم…"
          className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:border-sky-300 focus:bg-white" />
      </label>

      {error && duplicates.length === 0 ? (
        <p role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">{error}</p>
      ) : null}

      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={busy || fullName.trim().length < 2}
          className="flex-1 rounded-2xl bg-slate-950 py-3 text-xs font-black text-white disabled:opacity-40">
          {busy ? "جارٍ الحفظ…" : "احفظ وافتح الملف"}
        </button>
        <button type="button" onClick={onCancel}
          className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs font-black text-slate-600">
          إلغاء
        </button>
      </div>
    </form>
  );
}
