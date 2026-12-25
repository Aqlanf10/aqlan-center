"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CLINIC_BASE_CURRENCY, formatMoney, isCurrency, type Currency } from "@/lib/money";
import { friendlyDateLong } from "@/lib/reminders";
import { PageHeader } from "@/components/PageHeader";
import { financeLinks } from "@/components/financeLinks";
import { useSession } from "@/components/SessionProvider";
import { FinanceNavigation } from "@/components/FinanceNavigation";
import { canonicalFinanceScreenAccess } from "@/lib/canonical-finance-ui";
import { PartyOpeningBalances } from "@/components/PartyOpeningBalances";

/**
 * الأرصدة الافتتاحية — لوحة مراجعة لا لوحة إدخال.
 *
 * الإدخال مكانه ملف المريض نفسه، لأن رصيدًا افتتاحيًا يُكتب من قائمة عامة يُسند إلى
 * الاسم الخطأ بسهولة. وهذه الشاشة للسؤال الذي يُسأل مرة واحدة بعد إدخال البيانات
 * القديمة: **كم أدخلنا؟ وعلى كم مريضًا؟** — فمجموعٌ يخالف ما في الدفتر الورقي
 * يُكتشف اليوم لا بعد أن تُبنى عليه ستة أشهر من التقارير.
 */

interface OpeningRow {
  patientId: number;
  patientName: string;
  phone: string | null;
  /** (P1-5ب) عملة الرصيد — يبقى بها. */
  currency: Currency;
  amountMinor: number;
  asOfDate: string;
  note: string | null;
  createdBy: string | null;
}

export default function OpeningBalancesPage() {
  const session=useSession();
  const access=session?.canonical?canonicalFinanceScreenAccess(session):null;
  if(access&&!access.patientOpening&&!access.partyOpening)return <p role="alert">لا تملك صلاحية الأرصدة الافتتاحية.</p>;
  return <OpeningContent key={JSON.stringify([session?.username,session?.role,session?.patientScope,session?.isOwner,session?.canonical,[...(session?.capabilities??[])].sort()])}
    governed={!!access} patients={access?.patientOpening??true} parties={access?.partyOpening??true}
    canOpenPatient={access?access.patientOpening:session?.role!=="accountant"}/>;
}
function OpeningContent({governed,patients,parties,canOpenPatient}:{governed:boolean;patients:boolean;parties:boolean;canOpenPatient:boolean}) {
  // (TD-05) الأساس دستوري من الكود.
  const fallbackBase: Currency = CLINIC_BASE_CURRENCY;

  const [rows, setRows] = useState<OpeningRow[]>([]);
  const [base, setBase] = useState<Currency>(fallbackBase);
  const [totalMinor, setTotalMinor] = useState(0);
  const [totals, setTotals] = useState<Partial<Record<Currency, number>>>({});
  const [page,setPage]=useState<{offset:number;limit:number;total:number;patientCount:number}|null>(null);
  const [offset,setOffset]=useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /* (FIA-1) تبويبان: أرصدة المرضى السابقة، وديون المعامل والموردين السابقة. */
  const [tab, setTab] = useState<"patients" | "parties">(patients?"patients":"parties");
  const [tabReady,setTabReady]=useState(false);
  useEffect(() => {
    // بعد التركيب لا قبله: قراءة الرابط أثناء العرض على الخادم تُفسد المطابقة (hydration).
    if (parties&&new URLSearchParams(window.location.search).get("tab") === "parties") setTab("parties");
    setTabReady(true);
  }, [parties]);

  const sequence=useRef(0);
  const load = useCallback(async () => {
    if(!tabReady||!patients||tab!=="patients")return;
    const current=++sequence.current;
    setRows([]);setTotals({});setPage(null);setError(null);
    setLoading(true);
    try {
      const response = await fetch(governed?`/api/opening-balances?offset=${offset}`:"/api/opening-balances", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      if(current!==sequence.current)return;
      if(governed&&(!Array.isArray(payload.balances)||!payload.page||payload.page.offset!==offset
        ||![payload.page.limit,payload.page.total,payload.page.patientCount].every(n=>Number.isSafeInteger(n)&&n>=0)
        ||payload.page.limit!==100||!payload.totalsByCurrency||!Object.entries(payload.totalsByCurrency).every(([c,n])=>isCurrency(c)&&Number.isSafeInteger(n))))throw new Error("تعذّر التحقق من الأرصدة الافتتاحية.");
      setRows(payload.balances as OpeningRow[]);
      setPage(payload.page??null);
      setTotalMinor(payload.totalMinor as number);
      setTotals((payload.totalsByCurrency ?? {}) as Partial<Record<Currency, number>>);
      if (isCurrency(payload.baseCurrency)) setBase(payload.baseCurrency);
      setError(null);
    } catch (loadError) {
      if(current===sequence.current)setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      if(current===sequence.current)setLoading(false);
    }
  }, [governed,patients,tab,offset,tabReady]);

  useEffect(() => { void load(); return()=>{++sequence.current}; }, [load]);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-5">
      <PageHeader
        title="الأرصدة الافتتاحية"
        subtitle="ما كان قبل بدء العمل بالبرنامج — على المرضى، وعلى المركز للمعامل والموردين"
        links={governed?undefined:financeLinks("/finance/opening")}
      />

      {governed&&<FinanceNavigation currentHref="/finance/opening"/>}
      <div className="mb-4 grid grid-cols-2 gap-2" role="tablist" aria-label="نوع الأرصدة السابقة">
        {([["patients", "أرصدة المرضى السابقة"], ["parties", "ديون المعامل والموردين السابقة"]] as const).filter(([key])=>key==="patients"?patients:parties).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`rounded-xl border px-3 py-2 text-sm font-bold ${tab === key ? "border-navy-800 bg-navy-800 text-white" : "border-slate-200 bg-white text-navy-900"}`}>
            {label}
          </button>
        ))}
      </div>

      {!tabReady ? <p>جارٍ التحميل…</p> : tab === "parties" ? <PartyOpeningBalances governed={governed}/> : (<>

      {error ? (
        <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      ) : null}

      {!loading&&!error&&(!governed||page?.offset===offset)&&<section className="mb-4 rounded-2xl border-2 border-navy-800 bg-white p-4 text-center">
        {/* (P1-5ب) مجموعٌ لكل عملة — لا رقم يمزج اليمني بالسعودي والدولار. */}
        {Object.keys(totals).length > 1 ? (
          <div className="flex flex-wrap justify-center gap-x-6 gap-y-1">
            {(Object.entries(totals) as [Currency, number][]).map(([currency, minor]) => (
              <p key={currency} className="text-xl font-extrabold">{formatMoney(minor, currency)}</p>
            ))}
          </div>
        ) : (
          <p className="text-2xl font-extrabold">{formatMoney(Object.values(totals)[0] ?? totalMinor, (Object.keys(totals)[0] as Currency | undefined) ?? base)}</p>
        )}
        <p className="mt-1 text-[11px] font-bold text-slate-500">
          على {page?.patientCount??new Set(rows.map((row) => row.patientId)).size} مريضًا — أُثبتت أصولًا افتتاحية لا إيرادًا
        </p>
      </section>}

      {!governed&&<p className="mb-4 rounded-2xl border border-slate-200 bg-white p-3 text-[11px] font-bold leading-5 text-slate-500">
        الإدخال والتعديل من ملف المريض: افتح الملف ← تبويب «الحساب» ← «رصيد افتتاحي».
      </p>}

      {loading ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">جارٍ التحميل…</p>
      ) : error||governed&&page?.offset!==offset ? null : rows.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          {governed&&page&&page.total>0?"لا أرصدة في الصفحة الحالية.": "لا أرصدة افتتاحية مُدخلة."}
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={`${row.patientId}-${row.currency}`} className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3">
              <div className="min-w-[9rem] flex-1">
                {canOpenPatient ? <a href={`/patients/${row.patientId}`}
                  className="block truncate text-sm font-extrabold underline decoration-slate-300 underline-offset-4">
                  {row.patientName}
                </a> : <span className="block truncate text-sm font-extrabold">{row.patientName}</span>}
                <p className="truncate text-[11px] text-slate-500">
                  {friendlyDateLong(row.asOfDate)}
                  {row.note ? ` · ${row.note}` : ""}
                  {row.createdBy ? ` · أدخله ${row.createdBy}` : ""}
                </p>
              </div>
              <span className="shrink-0 text-sm font-extrabold">{formatMoney(row.amountMinor, row.currency ?? base)}</span>
            </li>
          ))}
        </ul>
      )}
      {governed&&page?.offset===offset&&!loading&&!error&&<div className="my-4 flex items-center justify-between" aria-label="صفحات الأرصدة">
        <button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-page.limit))}>السابق</button>
        <span>{page.total?offset+1:0}–{Math.min(offset+page.limit,page.total)} من {page.total} رصيدًا</span>
        <button disabled={offset+page.limit>=page.total} onClick={()=>setOffset(offset+page.limit)}>التالي</button>
      </div>}
      </>)}
    </main>
  );
}
