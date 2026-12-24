import { describe, expect, it } from "vitest";
import { canonicalDestinationAllowed, canonicalPagesFor } from "../lib/canonical-navigation";

describe("daily finance destinations follow exact canonical screen access", () => {
 it("keeps G4-5 journal view independent of role and blocks the reception override", () => {
  expect(canonicalDestinationAllowed("/finance/accounting",["reports.financial.view"],false,{role:"accountant"})).toBe(true);
  expect(canonicalDestinationAllowed("/finance/accounting",["reports.financial.view"],false,{role:"reception"})).toBe(false);
  expect(canonicalDestinationAllowed("/finance/accounting",["finance.revenue.view"],false,{role:"accountant"})).toBe(false);
 });
 it("requires ledger and scope, independent of appointment scope", () => {
  expect(canonicalDestinationAllowed("/finance/debts",["finance.patient-ledger.view"],false,{patientScope:"own",appointmentScope:"none"})).toBe(true);
  expect(canonicalDestinationAllowed("/finance/debts",["finance.patient-ledger.view"],false,{patientScope:"none",appointmentScope:"all"})).toBe(false);
  expect(canonicalDestinationAllowed("/finance/debts",["finance.invoices.view"],false,{patientScope:"all"})).toBe(false);
 });
 it("requires exact numeric party detail and independent grant", () => {
  expect(canonicalDestinationAllowed("/finance/parties/12",["finance.suppliers.view"],false)).toBe(true);
  expect(canonicalDestinationAllowed("/finance/parties/0",["finance.suppliers.view"],false)).toBe(false);
  expect(canonicalDestinationAllowed("/finance/parties/12/unknown",[],true)).toBe(false);
  expect(canonicalDestinationAllowed("/finance/parties/12",["finance.payables.record"],false)).toBe(false);
  expect(canonicalPagesFor(["finance.suppliers.view"],false).some(p=>p.href==="/finance/parties/[id]")).toBe(false);
 });
 it("separates reconciliation view, shift operation and untransferred routes", () => {
  expect(canonicalDestinationAllowed("/finance/reconciliation",["finance.reconciliation.view"],false,{role:"accountant"})).toBe(true);
  expect(canonicalDestinationAllowed("/finance/reconciliation",["finance.reconciliation.view"],false,{role:"reception"})).toBe(false);
  expect(canonicalDestinationAllowed("/finance/reconciliation",["finance.shifts.operate"],false,{role:"accountant"})).toBe(false);
  expect(canonicalDestinationAllowed("/finance/opening",[],true)).toBe(false);
 });
});
