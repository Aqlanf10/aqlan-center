"use client";

import { use, useEffect, useState } from "react";
import { useClinicName } from "@/components/SettingsProvider";
import { formatMoney, type Currency } from "@/lib/money";
import { friendlyDateLong } from "@/lib/reminders";
import { Logo } from "@/components/Icon";

interface PlanDetail {
  id: number;
  patientId: number;
  patientName: string;
  patientPhone: string | null;
  title: string;
  totalMinor: number;
  baseCurrency: Currency;
  status: string;
  startDate: string;
  note: string | null;
  versionNumber: number;
  consentAt: string | null;
  portalDecision: "accepted" | "declined" | null;
  items: {
    id: number;
    serviceName: string;
    toothCode: number | null;
    surfaces: string | null;
    quantity: number;
    unitPriceMinor: number;
    totalMinor: number;
    status: string;
  }[];
  installments: { id: number; number: number; dueDate: string; amountMinor: number }[];
}

export default function TreatmentEstimatePrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const clinicName = useClinicName();
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`/api/plans/${id}`, { cache: "no-store" });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.message ?? "تعذّر تحميل الخطة.");
        setPlan(payload.plan as PlanDetail);
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "تعذّر تحميل الخطة.");
      }
    })();
  }, [id]);

  if (error) return <main className="p-8 text-center text-sm text-red-700">{error}</main>;
  if (!plan) return <main className="p-8 text-center text-sm text-slate-400">جارٍ تجهيز عرض السعر…</main>;

  const accepted = Boolean(plan.consentAt) || plan.portalDecision === "accepted";

  return (
    <main className="mx-auto min-h-screen max-w-[900px] bg-white p-6 text-slate-900 print:max-w-none print:p-0">
      <div className="mb-5 flex justify-end print:hidden">
        <button onClick={() => window.print()} className="rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-bold text-white">
          طباعة / حفظ PDF
        </button>
      </div>

      <article className="rounded-[24px] border border-slate-200 p-7 print:rounded-none print:border-0">
        <header className="flex items-start justify-between gap-5 border-b-2 border-slate-950 pb-5">
          <div className="flex items-center gap-3">
            <Logo className="h-12 w-12 text-slate-950" />
            <div>
              <h1 className="text-lg font-black">{clinicName}</h1>
              <p className="mt-1 text-xs font-bold text-slate-400">Treatment Estimate · عرض خطة وتكلفة العلاج</p>
            </div>
          </div>
          <div className="text-left">
            <p className="text-xs font-black">خطة #{plan.id}</p>
            <p className="mt-1 text-[11px] font-bold text-slate-500">الإصدار {plan.versionNumber}</p>
            <p className="mt-1 text-[11px] text-slate-400">{friendlyDateLong(plan.startDate)}</p>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-2 gap-4 rounded-2xl bg-slate-50 p-4">
          <div>
            <p className="text-[10px] font-bold text-slate-400">المريض</p>
            <p className="mt-1 text-sm font-black">{plan.patientName}</p>
            {plan.patientPhone ? <p className="mt-1 text-[11px] text-slate-500" dir="ltr">{plan.patientPhone}</p> : null}
          </div>
          <div>
            <p className="text-[10px] font-bold text-slate-400">الخطة</p>
            <p className="mt-1 text-sm font-black">{plan.title}</p>
            <p className={`mt-1 inline-block rounded-full px-2 py-1 text-[10px] font-bold ${
              accepted ? "bg-emerald-100 text-emerald-800" : plan.portalDecision === "declined" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"
            }`}>
              {accepted ? "مقبولة ومقفلة" : plan.portalDecision === "declined" ? "رفضها المريض" : "بانتظار الموافقة"}
            </p>
          </div>
        </section>

        <section className="mt-6">
          <h2 className="mb-3 text-sm font-black">تفاصيل العلاج</h2>
          {plan.items.length > 0 ? (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-y border-slate-300 bg-slate-50 text-right">
                  <th className="p-2">الخدمة</th>
                  <th className="p-2">السن</th>
                  <th className="p-2">الكمية</th>
                  <th className="p-2">سعر الوحدة</th>
                  <th className="p-2 text-left">الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {plan.items.map((item) => (
                  <tr key={item.id} className="border-b border-slate-200">
                    <td className="p-2 font-bold">{item.serviceName}</td>
                    <td className="p-2">{item.toothCode ?? "—"}{item.surfaces ? ` · ${item.surfaces}` : ""}</td>
                    <td className="p-2">{item.quantity}</td>
                    <td className="p-2">{formatMoney(item.unitPriceMinor, plan.baseCurrency)}</td>
                    <td className="p-2 text-left font-black">{formatMoney(item.totalMinor, plan.baseCurrency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="rounded-xl border border-slate-200 p-3 text-xs text-slate-600">
              اتفاق علاجي بمبلغ إجمالي دون بنود تفصيلية.
            </p>
          )}
        </section>

        <section className="mt-6 flex items-end justify-between gap-5 border-t-2 border-slate-950 pt-5">
          <div className="max-w-lg">
            {plan.note ? (
              <>
                <p className="text-[10px] font-bold text-slate-400">ملاحظات</p>
                <p className="mt-1 text-xs leading-6 text-slate-600">{plan.note}</p>
              </>
            ) : null}
            <p className="mt-4 text-[10px] leading-5 text-slate-400">
              هذا المستند يمثل الإصدار الموضح أعلاه. بعد موافقة المريض تُقفل بنود الاتفاق،
              وأي تغيير جوهري يُصدر في نسخة جديدة حفاظًا على أثر الاتفاق.
            </p>
          </div>
          <div className="min-w-[220px] rounded-2xl bg-slate-950 p-4 text-white">
            <p className="text-[10px] font-bold text-white/55">الإجمالي المتفق عليه</p>
            <p className="mt-2 text-xl font-black">{formatMoney(plan.totalMinor, plan.baseCurrency)}</p>
          </div>
        </section>

        {plan.installments.length > 0 ? (
          <section className="mt-6">
            <h2 className="mb-2 text-sm font-black">جدول الأقساط</h2>
            <div className="grid grid-cols-2 gap-2">
              {plan.installments.map((one) => (
                <div key={one.id} className="flex justify-between rounded-xl border border-slate-200 px-3 py-2 text-[11px]">
                  <span>قسط {one.number} · {friendlyDateLong(one.dueDate)}</span>
                  <strong>{formatMoney(one.amountMinor, plan.baseCurrency)}</strong>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <footer className="mt-8 border-t border-slate-200 pt-4 text-center text-[9px] font-semibold text-slate-400">
          {clinicName} · مستند مولّد من AQLAN CENTER
        </footer>
      </article>
    </main>
  );
}
