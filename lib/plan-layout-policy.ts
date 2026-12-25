/** A narrow, reusable draft-layout witness. Both aliases are fixed SQL source
 * identifiers (p=treatment_plans, i=plan_items). No dynamic request data.
 * This is an action-eligibility bit, not a financial projection. The writer
 * evaluates the same rule after the patient/plan/item locks. */
export const DRAFT_PLAN_LAYOUT_ELIGIBLE_SQL = `(
  p.status='active' AND p.consent_at IS NULL
  AND i.status='planned' AND i.visit_id IS NULL AND i.done_at IS NULL
  AND i.case_id IS NULL AND i.sessions_completed=0
  AND i.billing_status='unbilled'
  AND (i.planned_visit_number IS NULL OR i.planned_visit_number BETWEEN 1 AND 30)
  AND (i.session_count IS NULL OR i.session_count BETWEEN 1 AND 30)
  AND (i.note IS NULL OR char_length(i.note)<=300)
  AND (i.origin IS NULL OR i.origin='plan')
  AND i.billed_invoice_id IS NULL AND i.origin_invoice_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM treatment_sessions s WHERE s.plan_item_id=i.id)
  AND NOT EXISTS (SELECT 1 FROM visit_procedures v WHERE v.plan_item_id=i.id)
  AND NOT EXISTS (SELECT 1 FROM invoice_items f WHERE f.plan_item_id=i.id OR (f.source_type='plan_item' AND f.source_id=i.id))
  AND NOT EXISTS (SELECT 1 FROM legacy_treatment_agreements h WHERE h.plan_item_id=i.id)
  AND NOT EXISTS (SELECT 1 FROM plan_item_dependencies d WHERE d.item_id=i.id OR d.requires_item_id=i.id)
  AND NOT EXISTS (SELECT 1 FROM approved_agreement_principals a WHERE a.plan_id=p.id)
  AND NOT EXISTS (SELECT 1 FROM plan_installments j WHERE j.plan_id=p.id)
  AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.plan_id=p.id)
  AND NOT EXISTS (SELECT 1 FROM payments v WHERE v.plan_id=p.id)
)`;

export const PLAN_LAYOUT_REFUSAL = "هذا البند غير قابل لتعديل المسودة؛ راجع الخطة الحالية دون تغيير السجل المحفوظ.";
export interface PlanLayoutSnapshot { plannedVisitNumber: number | null; sessionCount: number | null; note: string | null }
export function isPlanLayoutSnapshot(value: unknown): value is PlanLayoutSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p=value as PlanLayoutSnapshot;
  const count=(n:unknown)=>n===null||Number.isSafeInteger(n)&&Number(n)>=1&&Number(n)<=30;
  return Object.keys(p).sort().join(",")==="note,plannedVisitNumber,sessionCount" && count(p.plannedVisitNumber)&&count(p.sessionCount) && (p.note===null||typeof p.note==="string"&&p.note.length<=300);
}
