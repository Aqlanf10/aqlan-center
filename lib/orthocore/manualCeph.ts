import type { MeasurementAnalysis, RecordStage } from './types';

export const MANUAL_CEPH_SOURCE = 'manual_printout_entry';
export const MANUAL_CEPH_ID_PREFIX = 'ana-ceph-man-';
export const MANUAL_CEPH_UNITS = {
  SNA: 'deg', SNB: 'deg', ANB: 'deg', WITS_MM: 'mm', FMA: 'deg', SN_GOGN: 'deg',
  U1_SN: 'deg', U1_NA_DEG: 'deg', U1_NA_MM: 'mm', IMPA: 'deg', L1_NB_DEG: 'deg',
  L1_NB_MM: 'mm', INTERINCISAL: 'deg', NASOLABIAL: 'deg', LS_ELINE: 'mm', LI_ELINE: 'mm',
} as const;
export type ManualCephMetricKey = keyof typeof MANUAL_CEPH_UNITS;

export function isManualCephEntry(a: MeasurementAnalysis) {
  return a.analysisType === 'cephalometric' && a.isManualEntry === true && a.analysisSystem === 'manual'
    && a.measurementSource === MANUAL_CEPH_SOURCE && !a.isExamplePreview;
}

// The external ID convention never takes precedence over explicit manual provenance.
export function cephAnalysisIdKind(a: MeasurementAnalysis, persisted?: MeasurementAnalysis) {
  if (!a.id.startsWith('webceph-')) return 'ordinary';
  const manualMarker = (row: MeasurementAnalysis) => row.analysisType === 'cephalometric'
    && (row.isManualEntry === true || row.analysisSystem === 'manual' || row.measurementSource === MANUAL_CEPH_SOURCE);
  return manualMarker(a) || (persisted && manualMarker(persisted)) ? 'reserved-manual-conflict' : 'legacy-webceph';
}

export function isUnlinkedManualCephDraft(a: MeasurementAnalysis) {
  return isManualCephEntry(a) && (['T0', 'T1', 'T2', 'T3'] as RecordStage[]).includes(a.stage)
    && a.linkedMediaId == null && a.cephRaster == null && a.cephRuler == null && a.pixelsPerMm == null
    && a.calibrationValid === false && a.landmarkCount === 0
    && !!a.landmarks && typeof a.landmarks === 'object' && !Array.isArray(a.landmarks)
    && Object.keys(a.landmarks).length === 0 && a.approvalStatus === 'draft'
    && a.approvedVersion == null && a.approvedBy == null && a.approvedByUserId == null && a.approvedAt == null
    && a.secondaryApprovedBy == null && a.secondaryApprovedByUserId == null && a.secondaryApprovedAt == null;
}

export function hasManualCephMetrics(metrics: MeasurementAnalysis['metrics']) {
  if (!Array.isArray(metrics)) return false;
  const seen = new Set<string>();
  let entered = false;
  for (const m of metrics) {
    if (!m || !Object.hasOwn(MANUAL_CEPH_UNITS, m.key) || seen.has(m.key)
      || m.unit !== MANUAL_CEPH_UNITS[m.key as ManualCephMetricKey] || m.source !== MANUAL_CEPH_SOURCE
      || (m.value !== null && !Number.isFinite(m.value))) return false;
    seen.add(m.key);
    entered ||= m.value !== null;
  }
  return entered;
}

export function manualCephValues(analyses: readonly MeasurementAnalysis[], stage: RecordStage): Record<string, string> {
  // Drafts are prepended on save. Don't infer a manual draft from an unlinked drawing.
  const latest = analyses.find(a => a.stage === stage && isUnlinkedManualCephDraft(a));
  const metrics = Array.isArray(latest?.metrics) ? latest.metrics : [];
  return Object.fromEntries(metrics.filter(m => m && Object.hasOwn(MANUAL_CEPH_UNITS, m.key)
    && m.unit === MANUAL_CEPH_UNITS[m.key as ManualCephMetricKey]
    && m.source === MANUAL_CEPH_SOURCE && Number.isFinite(m.value)).map(m => [m.key, String(m.value)]));
}
