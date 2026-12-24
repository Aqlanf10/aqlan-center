export interface FinanceScreenActor { role:string; isOwner?:boolean; capabilities?:readonly string[]; patientScope?:string; linkedClinician?:boolean }
export function canonicalFinanceScreenAccess(actor:FinanceScreenActor) {
  const owner=actor.isOwner===true, has=(grant:string)=>owner||actor.capabilities?.includes(grant)===true;
  const accounting=owner||actor.role!=="reception"&&has("reports.financial.view");
  const debt=owner||(has("finance.patient-ledger.view")&&["all","own"].includes(actor.patientScope??"none"));
  const parties=has("finance.suppliers.view");
  const reconciliation=owner||actor.role!=="reception"&&has("finance.reconciliation.view");
  return {accounting,journalPost:accounting&&has("finance.journal.post"),debt,debtReminder:debt&&has("messages.use"),
    parties,manageParties:parties&&has("finance.parties.manage"),recordPayable:parties&&has("finance.payables.record"),
    settlePayable:parties&&has("finance.expenses.create"),overrideRate:parties&&has("finance.expenses.create")&&has("finance.fx.manage"),
    commissionAll:has("finance.commissions.view-all"),hrOnboard:has("hr.directory.view")&&has("hr.staff.manage"),
    printVoucher:has("finance.expenses.view"),reconciliation,operateShift:reconciliation&&has("finance.shifts.operate")};
}
