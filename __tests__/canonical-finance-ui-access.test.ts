import { expect,it } from "vitest";
import { canonicalFinanceScreenAccess as access } from "../lib/canonical-finance-ui";
it("follows the approved G4-5 journal grant, never a role-derived writer",()=>{
  expect(access({role:"admin",capabilities:[]})).toMatchObject({accounting:false,journalPost:false});
  expect(access({role:"accountant",capabilities:["reports.financial.view"]})).toMatchObject({accounting:true,journalPost:false});
  expect(access({role:"accountant",capabilities:["reports.financial.view","finance.journal.post"]})).toMatchObject({accounting:true,journalPost:true});
  expect(access({role:"reception",capabilities:["reports.financial.view","finance.journal.post"]})).toMatchObject({accounting:false,journalPost:false});
});
it("keeps patient ledger, supplier settlement and shift operation authorities independent",()=>{
  expect(access({role:"doctor",patientScope:"own",capabilities:["finance.patient-ledger.view"]})).toMatchObject({debt:true,debtReminder:false,parties:false,accounting:false});
  expect(access({role:"admin",patientScope:"none",capabilities:["finance.patient-ledger.view"]}).debt).toBe(false);
  expect(access({role:"accountant",capabilities:["finance.suppliers.view","finance.expenses.create"]})).toMatchObject({parties:true,settlePayable:true,recordPayable:false,overrideRate:false,manageParties:false});
  expect(access({role:"accountant",capabilities:["finance.reconciliation.view"]})).toMatchObject({reconciliation:true,operateShift:false});
});

it("gates the three familiar price/budget/FX views independently of role labels and never exposes edit/export by read alone",()=>{
  expect(access({role:"admin",capabilities:[]})).toMatchObject({fx:false,expenseCategories:false,services:false,editExpenseCategories:false,editServices:false,exportExpenseCategories:false});
  expect(access({role:"doctor",capabilities:["clinical.visits.document"]}).services).toBe(false);
  expect(access({role:"reception",capabilities:["finance.service-prices.view","finance.service-prices.edit"]})).toMatchObject({services:true,editServices:true,fx:false,expenseCategories:false});
  expect(access({role:"accountant",capabilities:["finance.expenses.view","finance.reconciliation.view"]})).toMatchObject({fx:true,expenseCategories:true,editExpenseCategories:false,exportExpenseCategories:false,services:false});
  expect(access({role:"accountant",capabilities:["finance.expenses.view","settings.finance.edit","reports.export"]})).toMatchObject({expenseCategories:true,editExpenseCategories:true,exportExpenseCategories:true});
  expect(access({role:"admin",capabilities:["settings.finance.edit","finance.export","finance.fx.manage"]})).toMatchObject({fx:false,expenseCategories:false,editExpenseCategories:false,exportExpenseCategories:false});
  expect(access({role:"admin",isOwner:true})).toMatchObject({fx:true,expenseCategories:true,editExpenseCategories:true,exportExpenseCategories:true,services:true,editServices:true});
});

it("separates lab-account mapping read/edit from unrelated payments and journal grants",()=>{
  expect(access({role:"admin",capabilities:[]})).toMatchObject({labAccounting:false,editLabAccounting:false});
  expect(access({role:"accountant",capabilities:["finance.reconciliation.view"]})).toMatchObject({labAccounting:true,editLabAccounting:false,accounting:false,parties:false});
  expect(access({role:"accountant",capabilities:["finance.reconciliation.manage"]})).toMatchObject({labAccounting:false,editLabAccounting:false});
  expect(access({role:"accountant",capabilities:["finance.reconciliation.view","finance.reconciliation.manage"]})).toMatchObject({labAccounting:true,editLabAccounting:true,settlePayable:false});
});

it("opens only the independently admitted opening balance tab",()=>{
  expect(access({role:"accountant",patientScope:"none",capabilities:["finance.reconciliation.view"]})).toMatchObject({patientOpening:false,partyOpening:false});
  expect(access({role:"doctor",patientScope:"own",capabilities:["finance.reconciliation.view"]})).toMatchObject({patientOpening:true,partyOpening:false});
  expect(access({role:"accountant",capabilities:["finance.opening-balances.manage"]})).toMatchObject({patientOpening:false,partyOpening:true});
});

it("requires both money groups and the patient scope for financial installment plans",()=>{
  for(const capabilities of [["clinical.plans.view"],["finance.invoices.view"],["finance.patient-ledger.view"]]){
    expect(access({role:"doctor",patientScope:"own",capabilities}).installmentPlans).toBe(false);
  }
  expect(access({role:"accountant",patientScope:"all",capabilities:["finance.invoices.view","finance.patient-ledger.view"]}).installmentPlans).toBe(true);
  expect(access({role:"admin",patientScope:"none",capabilities:["finance.invoices.view","finance.patient-ledger.view"]}).installmentPlans).toBe(false);
});
