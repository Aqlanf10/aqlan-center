import { describe, expect, it } from 'vitest';
import { cephAnalysisIdKind, hasManualCephMetrics, MANUAL_CEPH_ID_PREFIX, isUnlinkedManualCephDraft, manualCephValues } from '@/lib/orthocore/manualCeph';
import type { AnalysisMetric, MeasurementAnalysis } from '@/lib/orthocore/types';

const metric = (key: string, value: number | null, unit: AnalysisMetric['unit'] = 'deg'): AnalysisMetric => ({
  key, value, unit, source: 'manual_printout_entry', labelAr: 'SYN', labelEn: 'SYN',
  normRange: '', formulaDesc: '', interpretation: '', requiresCalibration: unit === 'mm',
});
const draft: MeasurementAnalysis = {
  id: 'syn-manual', version: 1, stage: 'T0', analysisType: 'cephalometric', analysisSystem: 'manual',
  isManualEntry: true, measurementSource: 'manual_printout_entry', templateName: 'SYN', normSource: 'SYN',
  approvalStatus: 'draft', calibrationValid: false, calibrationSource: 'none',
  landmarkCount: 0, landmarks: {}, metrics: [metric('SNA', 81)],
  examiner: 'synthetic', createdAt: '2026-01-01T00:00:00.000Z',
};

describe('explicit Manual Ceph transcriptions', () => {
  it('uses the newest eligible manual draft per stage, never a trace, example or partial marker', () => {
    const rows: MeasurementAnalysis[] = [
      { ...draft, isManualEntry: false, analysisSystem: 'all', metrics: [metric('SNA', 103)] },
      { ...draft, linkedMediaId: 'doc-1', metrics: [metric('SNA', 108)] },
      { ...draft, isExamplePreview: true, metrics: [metric('SNA', 112)] },
      { ...draft, measurementSource: undefined, metrics: [metric('SNA', 90)] },
      { ...draft, approvalStatus: 'approved', metrics: [metric('SNA', 92)] },
      { ...draft, stage: 'T1', version: 2, metrics: [metric('SNA', 78), metric('WITS_MM', 0, 'mm')] },
      draft,
      { ...draft, version: 0, metrics: [metric('SNA', 84)] },
    ];
    expect(manualCephValues(rows, 'T0')).toEqual({ SNA: '81' });
    expect(manualCephValues(rows, 'T1')).toEqual({ SNA: '78', WITS_MM: '0' });
    expect(manualCephValues(rows, 'T2')).toEqual({});
  });

  it('accepts the existing worksheet keys and units without applying any new clinical range', () => {
    expect(isUnlinkedManualCephDraft(draft)).toBe(true);
    expect(hasManualCephMetrics([metric('LS_ELINE', -3.25, 'mm'), metric('ANB', null)])).toBe(true);
    expect(hasManualCephMetrics([metric('SNA', Infinity)])).toBe(false);
    expect(hasManualCephMetrics([metric('SNA', null)])).toBe(false);
    expect(hasManualCephMetrics([metric('FMA', 23, 'mm')])).toBe(false);
    expect(hasManualCephMetrics([metric('SNA', 81), metric('SNA', 82)])).toBe(false);
    expect(hasManualCephMetrics([metric('OTHER', 1)])).toBe(false);
  });

  it('classifies actual legacy snapshots separately from explicit manual provenance', () => {
    const manual = { ...draft, id: MANUAL_CEPH_ID_PREFIX + '12345' };
    const external: MeasurementAnalysis = {
      ...draft, id: 'webceph-12345', analysisSystem: 'Steiner / WebCeph Clinic',
      isManualEntry: undefined, measurementSource: undefined, linkedMediaId: 'doc-7',
    };
    const historicalConflict = { ...draft, id: external.id };
    expect(cephAnalysisIdKind(manual)).toBe('ordinary');
    expect(cephAnalysisIdKind(external, external)).toBe('legacy-webceph');
    expect(cephAnalysisIdKind(historicalConflict)).toBe('reserved-manual-conflict');
    expect(cephAnalysisIdKind({ ...external, measurementSource: draft.measurementSource })).toBe('reserved-manual-conflict');
    expect(cephAnalysisIdKind({ ...historicalConflict, isExamplePreview: true })).toBe('reserved-manual-conflict');
    expect(cephAnalysisIdKind(external, historicalConflict)).toBe('reserved-manual-conflict');
  });

  it('does not treat points, calibration, or a non-draft as an unlinked printout', () => {
    expect(isUnlinkedManualCephDraft({ ...draft, landmarks: { S: { x: 0.2, y: 0.2 } } })).toBe(false);
    expect(isUnlinkedManualCephDraft({ ...draft, calibrationValid: true })).toBe(false);
    expect(isUnlinkedManualCephDraft({ ...draft, pixelsPerMm: 4 })).toBe(false);
    expect(isUnlinkedManualCephDraft({ ...draft, approvalStatus: 'pending_second_approval' })).toBe(false);
  });
});
