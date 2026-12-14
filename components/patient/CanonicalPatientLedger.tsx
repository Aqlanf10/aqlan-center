"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { activeBalanceCurrencies, balanceText, CURRENCIES, formatMoney, invoiceNet, isCurrency } from "@/lib/money";
import type { buildPatientLedgerPayload } from "@/lib/patient-ledger-payload";

type Ledger = ReturnType<typeof buildPatientLedgerPayload>;

/** The server owns balances by currency. Reject a partial payload or mismatched document
 * rather than showing an invented zero or borrowing a document from another record. */
function validLedger(data: Ledger, patientId: number) {
  return isCurrency(data?.baseCurrency) && CURRENCIES.every(currency => {
    const row = data.balances?.[currency];
    return row && [row.dueMinor, row.billedMinor, row.openingMinor, row.collectedMinor].every(Number.isSafeInteger);
  }) && Array.isArray(data.invoices) && data.invoices.every(row => row.patientId === patientId && isCurrency(row.baseCurrency)
    && Number.isSafeInteger(row.totalMinor) && Number.isSafeInteger(row.discountMinor))
    && Array.isArray(data.payments) && data.payments.every(row => row.patientId === patientId && isCurrency(row.currency)
      && Number.isSafeInteger(row.amountMinor));
}

export function CanonicalPatientLedger({ patientId }: { patientId: number }) {
  const session = useSession();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ patientId: number; version: number; data: Ledger | null }>();
  const permitted = (grant: string) => session?.isOwner === true || session?.capabilities?.includes(grant) === true;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let data: Ledger | null = null;
      try {
        const response = await fetch(`/api/patients/${patientId}/ledger`, { cache: "no-store", signal: controller.signal });
        if (response.ok) {
          const body = await response.json();
          if (validLedger(body, patientId)) data = body;
        }
      } catch { /* Refuse unverified balances. */ }
      if (!controller.signal.aborted) setResult({ patientId, version, data });
    })();
    return () => controller.abort();
  }, [patientId, version]);

  if (result?.patientId !== patientId || result.version !== version) return <p role="status">جارٍ التحقق من رصيد الحساب…</p>;
  const ledger = result.data;
  if (!ledger) return <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
    تعذّرت قراءة حساب المريض. لا يُعدّ ذلك رصيدًا صفريًا.
    <button className="mx-2 font-bold underline" type="button" onClick={() => setVersion(n => n + 1)}>إعادة المحاولة</button>
  </p>;
  return (
    <section aria-label="حساب المريض" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm shadow-xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-navy-900">حساب المريض</h2>
        <a href={`/print/statement/${patientId}`} target="_blank" rel="noopener noreferrer" className="rounded-xl border px-3 py-2 font-bold text-navy-800">كشف الحساب</a>
      </div>
      {activeBalanceCurrencies(ledger.balances, ledger.baseCurrency).map(currency => {
        const bucket = ledger.balances[currency];
        return <div key={currency} data-testid="account-canonical-balance" data-currency={currency}
          className={`mb-3 rounded-2xl border-2 p-4 text-center ${bucket.dueMinor > 0 ? "border-amber-300 bg-amber-50" : bucket.dueMinor < 0 ? "border-brand-blue bg-white" : "border-emerald-300 bg-emerald-50"}`}>
          <p className="text-xl font-extrabold tabular-nums">{bucket.dueMinor === 0 ? "المستحق الحالي مسدّد" : balanceText(bucket, currency)}</p>
          <p className="mt-1 text-[11px] font-bold tabular-nums text-slate-500">
            مفوتر {formatMoney(bucket.billedMinor, currency)} · محصّل من المريض {formatMoney(bucket.collectedMinor, currency)}
            {bucket.openingMinor !== 0 ? ` · رصيد افتتاحي ${formatMoney(bucket.openingMinor, currency)}` : ""}
          </p>
        </div>;
      })}
      <h3 className="font-bold text-navy-900">الفواتير</h3>
      {!ledger.invoices.length && <p className="py-2 text-xs text-slate-500">لا توجد فواتير.</p>}
      <ul className="divide-y divide-slate-100">
        {ledger.invoices.map(invoice => <li className="flex flex-wrap justify-between gap-2 py-2" key={invoice.id}>
          <bdi>{invoice.invoiceNumber}</bdi>
          <span>{invoice.status === "cancelled" ? "ملغاة" : formatMoney(invoiceNet(invoice), invoice.baseCurrency)}</span>
          {permitted("finance.invoices.view") && <a target="_blank" rel="noopener noreferrer" className="font-semibold underline" href={`/print/invoice/${invoice.id}`}>طباعة الفاتورة</a>}
        </li>)}
      </ul>
      <h3 className="mt-4 font-bold text-navy-900">الدفعات والمرتجعات</h3>
      {!ledger.payments.length && <p className="py-2 text-xs text-slate-500">لا توجد دفعات.</p>}
      <ul className="divide-y divide-slate-100">
        {ledger.payments.map(payment => <li className="flex flex-wrap justify-between gap-2 py-2" key={payment.id}>
          <bdi>{payment.receiptNumber}</bdi>
          <span>{payment.kind === "refund" ? "مرتجع" : "قبض"} · {formatMoney(payment.amountMinor, payment.currency)}</span>
          {(permitted("finance.receipts.print-all") || (permitted("finance.receipts.print-own") && payment.createdBy === session?.username)) &&
            <a target="_blank" rel="noopener noreferrer" className="font-semibold underline" href={`/print/receipt/${payment.id}`}>طباعة السند</a>}
        </li>)}
      </ul>
    </section>
  );
}
