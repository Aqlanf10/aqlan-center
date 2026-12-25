import { duplicateIds, hasTraceImageId } from './cephImageScope';
import type { MeasurementAnalysis, MediaRecord, PatientCase, RecordStage } from './types';

type Mode = NonNullable<MeasurementAnalysis['photoViewMode']>;
const preferredView: Record<Mode, string> = {
  smile: 'extraoral_smile', frontal: 'extraoral_frontal', profile: 'extraoral_profile',
  intraoral_frontal: 'intraoral_frontal', intraoral_right: 'intraoral_right',
  intraoral_left: 'intraoral_left', intraoral_upper: 'intraoral_upper', intraoral_lower: 'intraoral_lower',
};

// Native uploads use doc-N, Studio uploads may have an opaque med-* ID.
// A changing signed URL is never an identity. A native path must agree with the stable IDs.
function documentKey(m: MediaRecord): string | undefined {
  if (!hasTraceImageId(m.id) || !m.originalUrl) return;
  const pathId = /^\/api\/documents\/([1-9]\d*)(?:[?#]|$)/.exec(m.originalUrl)?.[1];
  if (m.originalUrl.startsWith('/api/documents/') && !pathId) return;
  const native = m.id.startsWith('doc-') ? m.id.slice(4) : undefined;
  const ids = [native, m.documentId == null ? undefined : String(m.documentId), pathId]
    .filter((id): id is string => id !== undefined);
  if (ids.some(id => !/^[1-9]\d*$/.test(id) || id !== ids[0])) return;
  return ids.length ? 'doc-' + ids[0] : m.id;
}

export function photoScope(patient: Pick<PatientCase, 'id' | 'media' | 'analyses'>) {
  const ambiguous = duplicateIds(patient.media);
  const keys = patient.media.map(documentKey);
  const repeated = duplicateIds(keys.filter((key): key is string => !!key).map(id => ({ id })));
  const images = patient.media.filter((m, i) => {
    const key = keys[i];
    return !!key && !ambiguous.has(m.id) && !repeated.has(key)
      && (m.caseId == null || m.caseId === patient.id)
      && (m.mediaKind === 'photo' || m.mediaKind === 'radiograph');
  });
  const byId = new Map(images.map(m => [m.id, m]));
  const duplicates = duplicateIds(patient.analyses);
  const isLinked = (a: MeasurementAnalysis) => a.analysisType === 'photo_analysis' && !a.isExamplePreview
    && hasTraceImageId(a.id) && !duplicates.has(a.id) && !!a.photoViewMode && Object.hasOwn(preferredView, a.photoViewMode)
    && hasTraceImageId(a.linkedMediaId) && byId.has(a.linkedMediaId) && byId.get(a.linkedMediaId)?.stage === a.stage;
  return { images, isLinked, linked: patient.analyses.filter(isLinked) };
}

export function selectPhoto(scope: ReturnType<typeof photoScope>, stage: RecordStage, mode: Mode, requested?: string) {
  const options = scope.images.filter(m => m.stage === stage);
  const matches = options.filter(m => m.mediaKind === 'photo' && m.viewType === preferredView[mode]);
  // Never guess between peers or fall back when an explicit choice disappears.
  const image = requested === undefined ? (matches.length === 1 ? matches[0] : undefined)
    : options.find(m => m.id === requested);
  // New snapshots are prepended. Older snapshots stay in history, not on a different photograph.
  const current = image && scope.linked.find(a => a.linkedMediaId === image.id && a.photoViewMode === mode);
  return { image, options, current };
}
