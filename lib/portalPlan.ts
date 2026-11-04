import { createHash } from "node:crypto";
import type { TreatmentPlan } from "./db";

/** The exact agreement shown to the patient, without internal staff/patient data. */
export function portalPlanView(plan: TreatmentPlan) {
  return {
    id: plan.id,
    title: plan.title,
    totalMinor: plan.totalMinor,
    baseCurrency: plan.baseCurrency,
    status: plan.status,
    startDate: plan.startDate,
    note: plan.note,
    versionNumber: plan.versionNumber,
    consentAt: plan.consentAt,
    portalDecision: plan.portalDecision,
    portalDecidedAt: plan.portalDecidedAt,
    portalDecisionNote: plan.portalDecisionNote,
    installments: plan.installments.map(({ number, dueDate, amountMinor }) => ({ number, dueDate, amountMinor })),
    items: plan.items.map(({ id, serviceName, toothCode, surfaces, quantity, unitPriceMinor, totalMinor, status }) => ({
      id, serviceName, toothCode, surfaces, quantity, unitPriceMinor, totalMinor, status,
    })),
  };
}

/** Recomputed under the plan lock before recording either portal decision. */
export function planAgreementRevision(plan: TreatmentPlan): string {
  return createHash("sha256").update(JSON.stringify(portalPlanView(plan))).digest("hex");
}
