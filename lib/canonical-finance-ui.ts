export interface FinanceScreenActor { role:string; isOwner?:boolean; capabilities?:readonly string[]; patientScope?:string; linkedClinician?:boolean }
export function canonicalFinanceScreenAccess(actor:FinanceScreenActor) {
  const owner=actor.isOwner===true, has=(grant:string)=>owner||actor.capabilities?.includes(grant)===true;
  const accounting=owner||actor.role!=="reception"&&has("reports.financial.view");
  const debt=owner||(has("finance.patient-ledger.view")&&["all","own"].includes(actor.patientScope??"none"));
  const parties=has("finance.suppliers.view");
  const reconciliation=owner||actor.role!=="reception"&&has("finance.reconciliation.view");
  const installmentPlans=has("finance.invoices.view")&&has("finance.patient-ledger.view")&&["own","all"].includes(actor.patientScope??"none");
  const patientOpening=has("finance.reconciliation.view")&&[ "own","all" ].includes(actor.patientScope??"none"),partyOpening=has("finance.opening-balances.manage");
  const labAccounting=has("finance.reconciliation.view");
  const expenseCategories=has("finance.expenses.view"), services=has("finance.service-prices.view");
  return {installmentPlans:owner||installmentPlans,patientOpening:owner||patientOpening,partyOpening,labAccounting,editLabAccounting:labAccounting&&has("finance.reconciliation.manage"),fx:has("finance.reconciliation.view"),expenseCategories,editExpenseCategories:expenseCategories&&has("settings.finance.edit"),exportExpenseCategories:expenseCategories&&(has("reports.export")||has("finance.export")),services,editServices:services&&has("finance.service-prices.edit"),accounting,journalPost:accounting&&has("finance.journal.post"),debt,debtReminder:debt&&has("messages.use"),
    parties,manageParties:parties&&has("finance.parties.manage"),recordPayable:parties&&has("finance.payables.record"),
    settlePayable:parties&&has("finance.expenses.create"),overrideRate:parties&&has("finance.expenses.create")&&has("finance.fx.manage"),
    commissionAll:has("finance.commissions.view-all"),hrOnboard:has("hr.directory.view")&&has("hr.staff.manage"),
    printVoucher:has("finance.expenses.view"),reconciliation,operateShift:reconciliation&&has("finance.shifts.operate")};
}
