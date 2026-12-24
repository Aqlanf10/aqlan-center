import { describe, expect, it } from 'vitest';
import { governedCephReadinessSummary } from '@/lib/orthocore/cephReadinessSummary';
import { originalCephRaster } from '@/lib/orthocore/cephRaster';
import { CEPH_LANDMARKS_CATALOG } from '@/lib/orthocore/orthoMath';
import type { MeasurementAnalysis, MediaRecord, RecordStage } from '@/lib/orthocore/types';

const media = (id: number, stage: RecordStage = 'T0', caseId = 1): MediaRecord => ({
  id: 'doc-' + id, originalUrl: '/api/documents/' + id, caseId: 'ortho-case-' + caseId,
  stage, viewType: 'lateral_ceph', mediaKind: 'radiograph',
  cephRaster: originalCephRaster(caseId, { id, kind: 'ceph', orthoCaseId: caseId, mimeType: 'image/png', width: 600, height: 300 }, stage),
  editorState: { rotationDeg: 0, tiltDeg: 0 },
} as MediaRecord);
const first = media(12), second = media(13, 'T1');
const landmarks = Object.fromEntries(CEPH_LANDMARKS_CATALOG.map(({ key }, i) => [
  key, { x: (i + 1) / 35, y: (1 + (i * 7) % 30) / 35 },
]));
const trace = (image: MediaRecord, id: string): MeasurementAnalysis => ({
  id, stage: image.stage, linkedMediaId: image.id, cephRaster: image.cephRaster,
  cephRuler: { raster: image.cephRaster!, p1: { x: 0.2, y: 0.4 }, p2: { x: 0.4, y: 0.4 }, knownMm: 30 },
  analysisType: 'cephalometric', analysisSystem: 'mcnamara', measurementSource: 'ceph_tracing_landmarks',
  version: 2, landmarkCount: 999, calibrationValid: true, calibrationSource: 'SYN', landmarks,
  metrics: [], templateName: 'SYN', normSource: 'SYN', examiner: 'SYN', createdAt: '2026-01-01T00:00:00Z',
});
const signed: MeasurementAnalysis = {
  ...trace(first, 'a'), approvedVersion: 2, approvalStatus: 'approved',
  approvedBy: 'SYN first', approvedByUserId: '10', approvedAt: '2026-01-01T01:00:00Z',
  secondaryApprovedBy: 'SYN second', secondaryApprovedByUserId: '20', secondaryApprovedAt: '2026-01-01T02:00:00Z',
};
const blank = {
  landmarkCount: 0, isCalibrated: false, isCephDualApproved: false,
  firstCephApprover: null, firstCephApprovedAt: null, secondCephApprover: null, secondCephApprovedAt: null,
};

describe('governed Ceph case summary', () => {
  it('uses the latest exact native saved draft, not a newer unrelated row or older approved image', () => {
    const draft = { ...trace(second, 'b'), landmarks: { S: landmarks.S, N: landmarks.N, A: landmarks.A },
      calibrationValid: false, cephRuler: undefined };
    const summary = governedCephReadinessSummary(1, [first, second], [
      { ...signed, id: 'manual', isManualEntry: true }, { ...signed, id: 'photo', analysisType: 'photo_analysis' },
      { ...signed, id: 'unlinked', linkedMediaId: undefined }, { ...signed, id: 'old-square', cephRaster: undefined },
      draft, signed,
    ]);
    expect(summary).toEqual({ ...blank, landmarkCount: 3 });
  });

  it('excludes stale stage, changed image/geometry, wrong case, ambiguous ID and external or example snapshots', () => {
    const wrongCase = media(12, 'T0', 2);
    for (const data of [
      { media: [], rows: [signed] },
      { media: [media(12, 'T1')], rows: [signed] },
      { media: [second], rows: [signed] },
      { media: [wrongCase], rows: [trace(wrongCase, 'other-case')] },
      { media: [first, first], rows: [signed] },
      { media: [first], rows: [signed, signed] },
      { media: [{ ...first, cephRaster: { ...first.cephRaster!, width: 601 } }], rows: [signed] },
      { media: [first], rows: [{ ...signed, isExamplePreview: true }] },
      { media: [first], rows: [{ ...signed, id: 'webceph-12' }] },
    ]) expect(governedCephReadinessSummary(1, data.media, data.rows)).toEqual(blank);
  });

  it('applies existing geometry, school landmarks, current version and independent signatures only to the summary', () => {
    const summarize = (a: MeasurementAnalysis) => governedCephReadinessSummary(1, [first], [a]);
    const expected = {
      ...blank, landmarkCount: Object.keys(landmarks).length, isCalibrated: true,
      firstCephApprover: signed.approvedBy, firstCephApprovedAt: signed.approvedAt,
    };
    expect(summarize(signed)).toEqual({ ...expected, isCephDualApproved: true,
      secondCephApprover: signed.secondaryApprovedBy, secondCephApprovedAt: signed.secondaryApprovedAt });
    expect(summarize({ ...signed, secondaryApprovedByUserId: signed.approvedByUserId })).toEqual(expected);
    expect(summarize({ ...signed, secondaryApprovedBy: undefined, secondaryApprovedAt: undefined })).toEqual(expected);
    expect(summarize({ ...signed, approvedVersion: 1 })).toMatchObject({ isCephDualApproved: false, firstCephApprover: null });
    expect(summarize({ ...signed, cephRuler: undefined })).toMatchObject({ isCalibrated: false, isCephDualApproved: false, firstCephApprover: null });
    const { Co: _co, ...missingRequired } = landmarks;
    expect(summarize({ ...signed, landmarks: missingRequired })).toEqual({
      ...blank, isCalibrated: true, landmarkCount: Object.keys(missingRequired).length,
    });
  });
});
