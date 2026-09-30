"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";

export interface PatientPick {
  id: number;
  patientNumber: string;
  fullName: string;
  phone: string | null;
  medicalAlert?: string | null;
}

export function PatientPicker({
  value,
  onChange,
  placeholder = "ابحث باسم المريض أو رقم الملف",
}: {
  value: PatientPick | null;
  onChange: (patient: PatientPick | null) => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<PatientPick[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (value || query.trim().length < 2) {
      setMatches([]);
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        setLoading(true);
        try {
          const response = await fetch(`/api/patients?q=${encodeURIComponent(query.trim())}`, { cache: "no-store" });
          if (!response.ok) return;
          const payload = await response.json();
          setMatches(Array.isArray(payload) ? (payload as PatientPick[]).slice(0, 8) : []);
        } finally {
          setLoading(false);
        }
      })();
    }, 250);
    return () => clearTimeout(timer);
  }, [query, value]);

  return (
    <div className="relative">
      {value ? (
        <div className="flex items-center gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-slate-950 text-[11px] font-black text-white">
            {value.fullName.trim().slice(0, 2)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-black text-slate-950">{value.fullName}</p>
            <p className="mt-0.5 text-[9px] font-bold text-slate-500">
              {value.patientNumber}{value.phone ? ` · ${value.phone}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => { onChange(null); setQuery(""); }}
            className="rounded-xl border border-sky-200 bg-white px-3 py-2 text-[10px] font-black text-sky-700"
          >
            تغيير
          </button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Icon name="search" className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={placeholder}
              aria-label="اختيار مريض"
              className="h-11 w-full rounded-2xl border border-slate-200 bg-white pr-10 pl-3 text-xs font-semibold text-slate-800 outline-none transition focus:border-sky-300 focus:ring-4 focus:ring-sky-100"
            />
          </div>
          {query.trim().length >= 2 ? (
            <div className="absolute z-30 mt-2 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              {loading ? (
                <p className="px-4 py-3 text-[10px] font-semibold text-slate-400">جارٍ البحث…</p>
              ) : matches.length === 0 ? (
                <p className="px-4 py-3 text-[10px] font-semibold text-slate-400">لا توجد نتيجة.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {matches.map((patient) => (
                    <li key={patient.id}>
                      <button
                        type="button"
                        onClick={() => { onChange(patient); setQuery(""); setMatches([]); }}
                        className="flex w-full items-center gap-3 px-4 py-3 text-right hover:bg-slate-50"
                      >
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-[10px] font-black text-slate-600">
                          {patient.fullName.trim().slice(0, 2)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] font-black text-slate-900">{patient.fullName}</span>
                          <span className="mt-0.5 block text-[9px] font-semibold text-slate-400">{patient.patientNumber}</span>
                        </span>
                        {patient.medicalAlert ? (
                          <span className="rounded-full bg-rose-50 px-2 py-1 text-[8px] font-black text-rose-700">تنبيه طبي</span>
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
