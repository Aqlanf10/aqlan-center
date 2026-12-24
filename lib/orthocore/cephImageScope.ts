import type { MeasurementAnalysis, PatientCase, RecordStage } from './types';

export function isTrace(row: MeasurementAnalysis) {
  return row.analysisType === 'cephalometric' && !row.isManualEntry && row.analysisSystem !== 'manual';
}

// Identifiers are opaque and case-sensitive. Don't normalize an absent or ambiguous reference into a match.
export function hasTraceImageId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id === id.trim() && !/^(?:doc-)?0+$/.test(id);
}

export function duplicateIds(rows: readonly { id: string }[]) {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const { id } of rows) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return duplicates;
}

// Only use the server-filtered workspace. Native documents don't repeat the enclosing case ID.
export function cephScope(patient: Pick<PatientCase, 'id' | 'media' | 'analyses'>) {
  const ambiguous = duplicateIds(patient.media);
  const images = patient.media.filter(m => hasTraceImageId(m.id) && !ambiguous.has(m.id)
    && (m.caseId == null || m.caseId === patient.id) && !!m.originalUrl
    && (m.mediaKind === 'radiograph' || m.mediaKind === 'photo'));
  const byId = new Map(images.map(m => [m.id, m]));
  const duplicateAnalyses = duplicateIds(patient.analyses);
  const history = patient.analyses.filter(isTrace);
  const isLinked = (row: MeasurementAnalysis) => !row.isExamplePreview && !duplicateAnalyses.has(row.id)
    && hasTraceImageId(row.linkedMediaId) && byId.has(row.linkedMediaId) && byId.get(row.linkedMediaId)?.stage === row.stage;
  const linked = history.filter(isLinked);
  return { images, history, linked, isLinked };
}

export function selectCephImage(scope: ReturnType<typeof cephScope>, stage: RecordStage, requestedId?: string) {
  const options = scope.images.filter(m => m.stage === stage);
  const image = requestedId === undefined
    ? options.find(m => m.viewType === 'lateral_ceph')
    : options.find(m => m.id === requestedId);
  // New snapshots are prepended. Never substitute another image when a selection disappears.
  const current = image && scope.linked.find(a => a.linkedMediaId === image.id);
  const references = scope.linked.filter(a => a.stage === 'T0');
  // A comparison is opt-in. Never guess which of multiple baseline images to overlay.
  const baseline = !image ? undefined : stage === 'T0' ? current
    : new Set(references.map(a => a.linkedMediaId)).size === 1 ? references[0] : undefined;
  return { options, image, current, baseline };
}
