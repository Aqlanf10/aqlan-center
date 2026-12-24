import { getAnalysisApprovalStatus } from './approvalGovernance';
import { cephScope } from './cephImageScope';
import { rasterForMedia, rulerScale, sameRaster, unitPoint } from './cephRaster';
import { validateAndRecomputeCephAnalysis } from './orthoMath';
import type { MeasurementAnalysis, MediaRecord } from './types';

// Case-level storage cache of a saved snapshot, not a UI selection, report approval, or sign command.
export function governedCephReadinessSummary(caseId: number, media: MediaRecord[], analyses: MeasurementAnalysis[]) {
  const scope = cephScope({ id: `ortho-case-${caseId}`, media, analyses });
  const originals = new Map(scope.images.map(m => [m.id, rasterForMedia(m)]));
  // Studio prepends snapshots. Do not choose an older calibrated/signed trace instead of the latest draft.
  const trace = scope.linked.find(a => {
    const raster = a.linkedMediaId ? originals.get(a.linkedMediaId) : undefined;
    return !a.id.startsWith('webceph-') && a.measurementSource === 'ceph_tracing_landmarks'
      && raster?.caseId === caseId && sameRaster(a.cephRaster, raster)
      && a.landmarks && Object.values(a.landmarks).every(unitPoint);
  });
  const empty = {
    landmarkCount: 0, isCalibrated: false, isCephDualApproved: false,
    firstCephApprover: null, firstCephApprovedAt: null, secondCephApprover: null, secondCephApprovedAt: null,
  };
  if (!trace?.linkedMediaId) return empty;
  const raster = originals.get(trace.linkedMediaId);
  if (!raster) return empty;

  // Read the scale of this saved trace, not a later ruler on any media.
  const pixelsPerMm = trace.calibrationValid ? rulerScale(raster, trace.cephRuler) : null;
  const isCalibrated = pixelsPerMm !== null;
  const validation = validateAndRecomputeCephAnalysis({
    landmarks: trace.landmarks,
    calibrationValid: isCalibrated,
    pixelsPerMm,
    analysisSystem: trace.analysisSystem ?? trace.title ?? 'all',
    imgW: raster.width,
    imgH: raster.height,
  });
  const landmarkCount = validation.validLandmarkCount;
  const approval = validation.validForApproval
    ? getAnalysisApprovalStatus({ ...trace, landmarkCount, calibrationValid: isCalibrated })
    : 'draft';
  const isCephDualApproved = approval === 'approved';

  return {
    landmarkCount, isCalibrated, isCephDualApproved,
    firstCephApprover: approval !== 'draft' ? trace.approvedBy ?? null : null,
    firstCephApprovedAt: approval !== 'draft' ? trace.approvedAt ?? null : null,
    secondCephApprover: isCephDualApproved ? trace.secondaryApprovedBy ?? null : null,
    secondCephApprovedAt: isCephDualApproved ? trace.secondaryApprovedAt ?? null : null,
  };
}
