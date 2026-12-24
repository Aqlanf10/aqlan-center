import { readPatientLocation, type PatientLocation, type PatientTab, type TreatmentSubTab } from "./patient-navigation";
import { unifiedOrthoIntent } from "./ortho-unit-preview";

/** The familiar patient navigation is a projection, not authorization.
 * Client role labels must never grant canonical actions or reveal a record.
 * The server has already admitted the file and every nested request re-proves scope. */
export type CanonicalWorkspaceAuthority = {
  canonical?: boolean;
  isOwner?: boolean;
  capabilities?: readonly string[];
  patientScope?: "none" | "own" | "all";
  appointmentScope?: "none" | "own" | "all";
};
export type CanonicalWorkspaceProjection = { care: boolean; balances: boolean; appointments: "none" | "own" | "all" };
export const PATIENT_WORKSPACE_TABS: ReadonlyArray<readonly [PatientTab, string, string]> = [
  ["summary", "الملخص", "📊"],
  ["treatment", "العلاج", "🦷"],
  ["today", "زيارة اليوم", "🪑"],
  ["account", "الحساب", "💳"],
  ["prescriptions", "الوصفات الطبية", "℞"],
  ["files", "الأشعة والملفات", "🗂️"],
];
export const PATIENT_TREATMENT_TABS: ReadonlyArray<readonly [TreatmentSubTab, string, string]> = [
  ["chart", "المخطط السني", "🦷"],
  ["plans", "خطط العلاج", "📋"],
  ["cases", "الحالات والمشاكل", "🩺"],
  ["endo", "علاج الجذور", "🦷"],
  ["ortho", "التقويم وسيفالو WebCeph", "📐"],
  ["lab", "المعمل والتركيبات", "🧪"],
  ["referrals", "الإحالات", "📨"],
  ["materials", "المستهلكات", "📦"],
];
export function hasCanonicalPatientScope(authority: CanonicalWorkspaceAuthority | null | undefined): boolean {
  return authority?.canonical === true && (authority.isOwner === true || authority.patientScope === "own" || authority.patientScope === "all");
}
export function canonicalPatientGrant(authority: CanonicalWorkspaceAuthority | null | undefined, capability: string): boolean {
  return hasCanonicalPatientScope(authority) && (authority?.isOwner === true || authority?.capabilities?.includes(capability) === true);
}
export function canonicalPatientWorkspace(authority: CanonicalWorkspaceAuthority | null | undefined, projection: CanonicalWorkspaceProjection, checkoutAllowed = false) {
  if (!hasCanonicalPatientScope(authority)) return { tabs: [] as PatientTab[], treatmentTabs: [] as TreatmentSubTab[] };
  // Require both the current authority and the accepted server projection, so a
  // stale care/balance flag cannot reveal sections after a grant is removed.
  const holds = (capability: string) => canonicalPatientGrant(authority, capability);
  const care = projection.care === true && ["clinical.plans.view", "clinical.visits.document", "clinical.xrays.view"].some(holds);
  const permitted: Record<TreatmentSubTab, boolean> = {
    chart: care,
    plans: holds("clinical.plans.view"),
    cases: care,
    endo: care,
    ortho: holds("clinical.ortho.view"),
    lab: holds("clinical.lab.view"),
    referrals: care,
    materials: care,
  };
  const treatmentTabs = PATIENT_TREATMENT_TABS.map(([id]) => id).filter(id => permitted[id]);
  const visible: Record<PatientTab, boolean> = {
    summary: true,
    treatment: treatmentTabs.length > 0,
    today: care || checkoutAllowed,
    account: (projection.balances === true && holds("finance.patient-ledger.view")) || (holds("finance.invoices.view") && holds("clinical.lab.view")),
    prescriptions: holds("clinical.prescriptions.write"),
    files: holds("clinical.xrays.view") || holds("clinical.xrays.upload"),
  };
  return { tabs: PATIENT_WORKSPACE_TABS.map(([id]) => id).filter(id => visible[id]), treatmentTabs };
}

/** Keep the established ceph deep-link alias as an explicit clinical pillar,
 * not a second editor. Invalid or foreign identifiers remain invalid and are
 * never translated into an authorized/default case by this presentation helper. */
export function readCanonicalWorkspaceLocation(search: string, patientId: number): PatientLocation {
  const location = readPatientLocation(search);
  const intent = unifiedOrthoIntent(search, patientId);
  return intent.open && !intent.invalid && intent.context?.pillar
    ? { ...location, context: { ...location.context, pillar: intent.context.pillar } }
    : location;
}
