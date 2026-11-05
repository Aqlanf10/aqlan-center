"use client";

import { useState } from "react";
import { PatientPicker, type PatientPick } from "@/components/PatientPicker";
import { PatientDocuments } from "@/components/PatientDocuments";
import { Icon } from "@/components/Icon";

export default function ImagingCenterPage() {
  const [patient, setPatient] = useState<PatientPick | null>(null);

  return (
    <main className="mx-auto max-w-[1480px] p-3 pb-24 sm:p-5">
      <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[18px] bg-slate-950 text-white">
            <Icon name="scan" className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-black text-sky-700">IMAGING CENTER</p>
            <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">التصوير والأشعة</h1>
            <p className="mt-1 text-[10px] font-semibold text-slate-400">
              بانورامي · سيفالو · صور سريرية · مقارنة قبل/بعد · تتبّع سيفالومتري
            </p>
          </div>
        </div>

        <div className="mt-4 max-w-2xl">
          <PatientPicker value={patient} onChange={setPatient} placeholder="اختر المريض لفتح دراسات التصوير…" />
        </div>
      </section>

      {patient ? (
        <section className="rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.04)] sm:p-5">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <a
              href={`/patients/${patient.id}?tab=documents`}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[9px] font-black text-slate-600"
            >
              فتح ملف المريض
            </a>
            <span className="text-[9px] font-semibold text-slate-400">
              كل ما يُرفع هنا يُحفظ في ملف المريض نفسه، وليس نسخة منفصلة.
            </span>
          </div>
          <PatientDocuments patientId={patient.id} mode="imaging" />
        </section>
      ) : (
        <section className="rounded-[26px] border border-dashed border-slate-300 bg-white p-12 text-center">
          <Icon name="scan" className="mx-auto h-9 w-9 text-slate-300" />
          <h2 className="mt-4 text-sm font-black text-slate-600">اختر مريضًا أولًا</h2>
          <p className="mt-2 text-[10px] font-semibold text-slate-400">
            ستظهر دراسات الأشعة والصور والمقارنة مباشرة هنا.
          </p>
        </section>
      )}
    </main>
  );
}
