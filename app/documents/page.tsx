"use client";

import { useState } from "react";
import { PatientPicker, type PatientPick } from "@/components/PatientPicker";
import { PatientDocuments } from "@/components/PatientDocuments";
import { Icon } from "@/components/Icon";

export default function DocumentsCenterPage() {
  const [patient, setPatient] = useState<PatientPick | null>(null);

  return (
    <main className="mx-auto max-w-[1480px] p-3 pb-24 sm:p-5">
      <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[18px] bg-slate-950 text-white">
            <Icon name="file" className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-black text-violet-700">DOCUMENT CENTER</p>
            <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">مركز المستندات</h1>
            <p className="mt-1 text-[10px] font-semibold text-slate-400">
              التقارير · الموافقات الموقعة · ملفات PDF · المستندات المرتبطة بالمريض
            </p>
          </div>
        </div>

        <div className="mt-4 max-w-2xl">
          <PatientPicker value={patient} onChange={setPatient} placeholder="ابحث عن المريض لفتح مستنداته…" />
        </div>
      </section>

      {patient ? (
        <section className="rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.04)] sm:p-5">
          <PatientDocuments patientId={patient.id} mode="documents" />
        </section>
      ) : (
        <section className="rounded-[26px] border border-dashed border-slate-300 bg-white p-12 text-center">
          <Icon name="file" className="mx-auto h-9 w-9 text-slate-300" />
          <h2 className="mt-4 text-sm font-black text-slate-600">اختر مريضًا لعرض مستنداته</h2>
          <p className="mt-2 text-[10px] font-semibold text-slate-400">
            المستندات تبقى مرتبطة بسجل المريض وبصلاحيات النظام الحالية.
          </p>
        </section>
      )}
    </main>
  );
}
