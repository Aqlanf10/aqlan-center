"use client";

import { useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { canonicalPatientGrant } from "@/lib/canonical-patient-workspace";
import { LAB_STATUS_LABEL, type LabOrder, type LabOrderClinicalDTO } from "@/lib/lab";
import { formatMoney, isCurrency } from "@/lib/money";
import { CanonicalLabOrderActions } from "@/components/lab/CanonicalLabOrderActions";
import { CanonicalLabCreateForm } from "@/components/lab/CanonicalLabCreateForm";
import { CanonicalLabCorrections } from "@/components/lab/CanonicalLabCorrections";
import { CanonicalLabAccounting } from "@/components/lab/CanonicalLabAccounting";

type Order = LabOrderClinicalDTO & Partial<Pick<LabOrder, "costMinor" | "costCurrency">>;
type Directory = { labParties?: {id: number; name: string}[]; doctors?: {id: number; name: string}[] };
type Feed = Directory & { orders: Order[]; projection: { costs: boolean } };

/** Patient-scoped counterpart of the canonical lab board. It never lists all
 * patients and the selected patient is fixed when creating an order. */
export function CanonicalPatientLabPanel({ patientId, patientName, patientNumber }: {patientId: number; patientName: string; patientNumber: string}) {
  const session = useSession();
  const holds = (capability: string) => canonicalPatientGrant(session, capability);
  const canView = holds("clinical.lab.view");
  const canOrder = holds("clinical.lab.order");
  const canCancel = holds("clinical.lab.cancel");
  const canDocument = holds("clinical.visits.document");
  const canRecordPayables = holds("finance.payables.record");
  const canViewCosts = holds("finance.cost-prices.view");
  const scope = JSON.stringify([session?.username, session?.isOwner, session?.patientScope, [...(session?.capabilities ?? [])].sort(), patientId]);
  const [version, setVersion] = useState(0);
  const [reading, setReading] = useState<{scope: string; version: number; feed: Feed | null; error: string | null} | null>(null);
  const current = reading?.scope === scope && reading.version === version ? reading : null;
  const refresh = () => setVersion(value => value + 1);
  const fixedPatient = { id: patientId, fullName: patientName, patientNumber };
  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/lab?patientId=${patientId}`, {cache: "no-store", signal: controller.signal});
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        const valid = res.ok && body && typeof body.projection?.costs === "boolean" &&
          Array.isArray(body.orders) && body.orders.every((order: Order) => order && order.patientId === patientId && Number.isSafeInteger(order.id));
        setReading(valid ? {scope, version, feed: body, error: null} :
          {scope, version, feed: null, error: body?.message ?? "تعذّر التحقق من أعمال مختبر هذا الملف."});
      } catch {
        if (!controller.signal.aborted) setReading({scope, version, feed: null, error: "تعذّر الاتصال بالخادم."});
      }
    })();
    return () => controller.abort();
  }, [patientId, scope, version, canView]);
  if (!canView) return null;
  const feed = current?.feed;
  // Keep an already-open creation form during a same-scope refresh (the draft
  // contains no authority). Remove it synchronously on denial or scope change.
  const creationDirectory = reading?.scope === scope && reading.feed ? reading.feed : null;
  return (
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4" data-testid="canonical-patient-lab">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-navy-900">المعمل والتركيبات</h2>
        <button type="button" onClick={refresh} className="min-h-11 rounded-xl border border-slate-300 px-3 text-xs font-bold text-navy-800">تحديث</button>
      </header>
      {canOrder && creationDirectory ? <CanonicalLabCreateForm directory={creationDirectory} fixedPatient={fixedPatient} onCreated={refresh} /> : null}
      {current?.error ? <p role="alert" className="text-sm text-red-700">{current.error}</p> : !feed ? <p role="status" className="text-sm text-slate-500">جارٍ تحميل إرساليّات المريض…</p> : <>
        {feed.orders.length === 0 ? <p className="mt-3 text-sm text-slate-500">لا إرساليّات مسجّلة لهذا المريض ضمن صلاحياتك.</p> : null}
        <ul className="mt-3 divide-y divide-slate-100">
          {feed.orders.map(order => <li key={order.id} className="py-3 text-sm" data-testid="canonical-patient-lab-order">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-bold text-navy-900">{order.workType}</p><p className="text-xs text-slate-600">{order.labName} · {order.dueDate}</p></div>
              <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-700">{LAB_STATUS_LABEL[order.status]}</span>
            </div>
            {canViewCosts && feed.projection.costs && typeof order.costMinor === "number" && isCurrency(order.costCurrency) ? (
              <p className="mt-1 text-xs text-slate-600">التكلفة: <bdi>{formatMoney(order.costMinor, order.costCurrency)}</bdi></p>
            ) : null}
            <CanonicalLabOrderActions order={order} canOrder={canOrder} canCancel={canCancel} onChanged={refresh} />
            {canDocument ? <CanonicalLabCorrections order={order} directory={feed} onChanged={refresh} /> : null}
            {canRecordPayables ? <CanonicalLabAccounting order={order} onChanged={refresh} /> : null}
          </li>)}
        </ul>
      </>}
    </section>
  );
}
