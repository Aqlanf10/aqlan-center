import type { SettingsMap } from "@/lib/settings";
import type { PlanListGrants, projectCanonicalPlan } from "@/lib/canonical-plan-list";
import { PrintHeader } from "@/components/PrintHeader";
import { PrintButton } from "@/components/PrintButton";
import { PrintMetadata, PrintTableFrame } from "@/components/PrintDocument";
import { formatMoney, isCurrency } from "@/lib/money";
import { friendlyDateLong } from "@/lib/reminders";

/** An intentionally non-signable projection of the precise M2 §9 grant
 * groups. No legacy full plan, hidden fields, substituted zero, consent or
 * newly inferred financial obligation is available to this component. */
export function CanonicalPartialPlanPrint({ plan, grants, settings }: {
  plan: ReturnType<typeof projectCanonicalPlan>;
  grants: PlanListGrants;
  settings: SettingsMap;
}) {
  const currency = isCurrency(plan.baseCurrency) ? plan.baseCurrency : null;
  const amount = (value: number | null | undefined) => currency && typeof value === "number" && Number.isFinite(value) ? formatMoney(value, currency) : "غير متاح";
  const approval = grants.account ? plan.approvedAgreement : undefined;
  const source = grants.account ? plan.invoiceFinancial : undefined;
  const currentApproval = approval?.available && approval.currency === currency ? approval : null;
  const sourceUnavailable = !!approval && !currentApproval || !!source && source.kind !== "invoice_backed";
  const progress = !sourceUnavailable && grants.account ? (currentApproval || (source?.kind === "invoice_backed" ? source : plan.progress)) : null;
  const scheduled = grants.prices ? plan.installments.filter((row): row is Extract<typeof row, { dueDate: string }> => "dueDate" in row && "amountMinor" in row && "number" in row) : [];
  return <><PrintButton /><div className="sheet sheet-a4" data-testid="canonical-partial-plan-print">
    <PrintHeader settings={settings} title="عرض مالي جزئي لخطة العلاج · Financial reference" />
    <PrintMetadata>
      <div>المريض: <b>{plan.patientName}</b></div>
      <div>رقم الخطة: <bdi>#{plan.id}</bdi></div>
      <div>موضوع الخطة: {plan.title}</div>
      <div>تاريخ بدء الخطة: {friendlyDateLong(plan.startDate)}</div>
    </PrintMetadata>
    <p style={{ fontWeight: 700 }}>مرجع للقراءة فقط حسب الصلاحيات؛ ليس اتفاقية توقيع ولا يثبت موافقة علاج أو مديونية جديدة.</p>
    {!currency && <p role="alert">عملة الخطة غير متاحة؛ لا تُعرض مبالغ بعملة مفترضة.</p>}
    {sourceUnavailable ? <p role="alert">الرصيد الحالي غير متاح؛ يلزم مراجعة مصدر الاتفاق.</p> : <section data-testid="partial-plan-total">
      <div className="line"><span>إجمالي الخطة المسجل</span><span>{amount(currentApproval?.totalMinor ?? (source?.kind === "invoice_backed" ? source.progress.totalMinor : plan.totalMinor))}</span></div>
    </section>}
    {grants.account && progress && <section data-testid="partial-plan-account">
      <h3>حساب الخطة المسجل</h3>
      <div className="line"><span>المسدد</span><span>{amount(progress.paidMinor)}</span></div>
      <div className="line"><span>المتبقي</span><span>{amount(progress.remainingMinor)}</span></div>
    </section>}
    {grants.prices && <section data-testid="partial-plan-schedule">
      <h3>جدول الأقساط المسجل {currentApproval?.deltaInvoiceIds?.length ? "(الأصلي)" : ""}</h3>
      {scheduled.length ? <PrintTableFrame><table className="items">
        <thead><tr><th>القسط</th><th>التاريخ</th><th>المبلغ المسجل</th></tr></thead>
        <tbody>{scheduled.map(row => <tr key={row.id}><td>{row.number}</td><td>{friendlyDateLong(row.dueDate)}</td><td>{amount(row.amountMinor)}</td></tr>)}</tbody>
      </table></PrintTableFrame> : <p>لا يوجد جدول أقساط محفوظ.</p>}
    </section>}
  </div></>;
}
