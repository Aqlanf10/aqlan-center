import { isDisbursementReport, isKnownUnifiedReport, canAccessUnifiedReport } from "./report-access";
import type { StaffCapability } from "./staff-capability-catalogue";
import type { ReportResult } from "./reports-types";

export const OPERATIONAL_SUBREPORTS = new Set<string>([
  "visits",
  "appointments",
  "recall",
  "appointment-performance",
  "chair-utilization",
  "recall-intelligence",
  "unscheduled-treatment",
  "internal-referrals",
  "chair-flow",
  "provider-utilization",
  "new-patient-intelligence",
  "patients",
  "ortho-duplicate-adjustments",
]);

export function canAccessCanonicalUnifiedReport(
  report: string,
  hasCap: (cap: StaffCapability) => boolean,
  isOwner: boolean,
): boolean {
  if (!isKnownUnifiedReport(report)) return false;
  if (isOwner) return true;
  if (report === "options") {
    return hasCap("reports.financial.view") || hasCap("reports.operational.view");
  }
  if (report === "doctor-commission" || report === "commission-detail") {
    return (
      hasCap("reports.financial.view")
      && (hasCap("finance.commissions.view-all") || hasCap("finance.commissions.view-own"))
    );
  }
  if (isDisbursementReport(report)) return hasCap("reports.financial.view") && hasCap("finance.expenses.view");
  if (report === "suppliers") {
    return hasCap("reports.financial.view") && hasCap("finance.suppliers.view");
  }
  if (report === "inventory") {
    return (
      (hasCap("reports.operational.view") || hasCap("reports.financial.view"))
      && hasCap("inventory.costs.view")
    );
  }
  if (report === "lab" || report === "lab-intelligence") {
    return (
      hasCap("reports.financial.view")
      && (hasCap("finance.suppliers.view") || hasCap("finance.cost-prices.view"))
    );
  }
  if (
    report === "daily"
    || report === "monthly"
    || report === "annual"
    || report === "practice-overview"
    || report === "practice-trends"
  ) {
    return (
      hasCap("reports.financial.view")
      && (hasCap("finance.expenses.view") || hasCap("finance.profits.view"))
    );
  }
  if (report === "patient-statement") {
    return hasCap("reports.financial.view") || hasCap("finance.patient-ledger.view");
  }
  if (OPERATIONAL_SUBREPORTS.has(report)) {
    return hasCap("reports.operational.view");
  }
  return hasCap("reports.financial.view");
}


/** These queries aggregate the entire clinic, not a clinician's own appointments.
 * Patient access and appointment access are independent capabilities. */
const APPOINTMENT_AGGREGATE_REPORTS = new Set(["appointments", "appointment-performance", "chair-utilization", "provider-utilization", "recall", "recall-intelligence", "unscheduled-treatment"]);
export interface CanonicalReportActor {
  role: string;
  isOwner: boolean;
  patientScope: "none" | "own" | "all";
  appointmentScope: "none" | "own" | "all";
  hasCapability: (capability: StaffCapability) => boolean;
}
export function canonicalReportScopeAllowed(report: string, actor: CanonicalReportActor): boolean {
  if (actor.isOwner) return true;
  if ((OPERATIONAL_SUBREPORTS.has(report) || report === "treatment-plans" || report === "plan-intelligence") && actor.patientScope !== "all") return false;
  if (APPOINTMENT_AGGREGATE_REPORTS.has(report) && actor.appointmentScope !== "all") return false;
  if (report === "patient-statement" && actor.patientScope === "none") return false;
  if (report === "ortho-duplicate-adjustments" && !actor.hasCapability("reports.clinical.view")) return false;
  return true;
}
export function canonicalReportVisible(report: string, actor: CanonicalReportActor): boolean {
  if (!actor.isOwner && actor.role === "reception" && !canAccessUnifiedReport("reception", report)) return false;
  return canonicalReportScopeAllowed(report, actor) && canAccessCanonicalUnifiedReport(report, actor.hasCapability, actor.isOwner);
}

/** Explicit allow-lists, never inferred from column type: monetary fields can be
 * formatted text, nested charts, labels, subtitles or links as well as amounts. */
const OPERATIONAL_PROJECTIONS: Record<string, { columns: string[]; kpis: string[] }> = {
  visits: {
    columns: ["visitDate","arrivedTime","patientId","patientNumber","patientName","phone","kind","doctorName","appointment","calledTime","seatedTime","finishedTime","waitMinutes","sessionMinutes","statusLabel"],
    kpis: ["visits","visitedPatients","firstVisits","completed","avgWait","avgSession"],
  },
  appointments: {
    columns: ["patientId","patientName","date","time","doctorName","serviceName","durationMinutes","statusLabel","confirmedLabel"],
    kpis: ["appointments","done","attended","no-show","cancelled","confirmed","attendance-rate"],
  },
  recall: {
    columns: ["patientId","patientName","kind","referenceDate","phone","doctorName","statusLabel"],
    kpis: ["open-past","missed","lapsed","recall-total"],
  },
  "appointment-performance": {
    columns: ["dimension","value","total","attended","noShow","cancelled","open","attendanceRate","noShowRate","cancellationRate"],
    kpis: ["booked","attended","no-show","cancelled","open","attendance-rate","no-show-rate","cancellation-rate"],
  },
  "chair-utilization": {
    columns: ["chair","availableMinutes","bookedMinutes","occupiedMinutes","idleMinutes","bookedRate","utilization","appointments","visits"],
    kpis: ["chairs","operating-days","daily-minutes","utilization","untimed"],
  },
  "recall-intelligence": {
    columns: ["patientId","patientName","patientNumber","phone","scheduledDate","doctorName","rebookedOn","returnedOn","stage"],
    kpis: ["due-now","open-past","lapsed","no-show","rebooked","returned"],
  },
  "unscheduled-treatment": {
    columns: ["patientId","patientName","patientNumber","phone","doctorName","startDate","pendingItems","lastVisit"],
    kpis: ["plans","patients","items"],
  },
  "internal-referrals": {
    columns: ["date","patientId","patientName","from","to","state","days"],
    kpis: ["open","requested","waiting_booking","scheduled","in_progress","returned","avg_days"],
  },
  "chair-flow": {
    columns: ["at","kind","patientId","patientName","visit","actor"],
    kpis: ["arrived","cleared","cleared_rate","bypasses","deferred"],
  },
  "provider-utilization": {
    columns: ["doctorName","appointments","attended","noShow","noShowRate","visits","patients","bookedMinutes","chairMinutes","avgVisitMinutes","utilization"],
    kpis: ["doctors","appointments","visits","booked-minutes","chair-minutes"],
  },
  "new-patient-intelligence": {
    columns: ["cohort","patients","visited","visitRate","planned","planRate","consented","consentRate","started","startRate"],
    kpis: ["new","visit-rate","plan-rate","consent-rate","start-rate"],
  },
  patients: {
    columns: ["patientId","patientName","patientNumber","phone","createdDate","statusLabel","visits","firstVisit","doctorName"],
    kpis: ["new","newWithVisit"],
  },
};
export function projectCanonicalOperationalReport(report: ReportResult): ReportResult {
  const selection = OPERATIONAL_PROJECTIONS[report.report];
  if (!selection) return report; // Only the reviewed operational reports above contain mixed projections.
  const columns = new Set(selection.columns), counts = new Set(selection.kpis);
  const safeColumns = report.columns?.filter(column => columns.has(column.key) && column.type !== "money")
    .map(({ key, label, type, patientKey }) => ({ key, label, type, ...(patientKey && columns.has(patientKey) ? { patientKey } : {}) }));
  return {
    report: report.report, title: report.title, periodLabel: report.periodLabel, from: report.from, to: report.to,
    baseCurrency: report.baseCurrency, filtersLabel: report.filtersLabel,
    kpis: report.kpis.filter(kpi => counts.has(kpi.key) && kpi.minor === undefined && kpi.currency === undefined)
      .map(({ key, label, count, text, tone }) => ({ key, label, count, text, tone })),
    columns: safeColumns,
    rows: report.rows?.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => columns.has(key)))),
  };
}
