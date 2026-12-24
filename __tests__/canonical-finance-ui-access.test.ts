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
