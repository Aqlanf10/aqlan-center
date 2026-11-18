import { describe, expect, it } from "vitest";
import { buildAnatomicalContours, transformTemplatePoint } from "@/lib/ceph-anatomical-contours";
import {
  CAIRO_ADULT_NORMS_2013,
  CAIRO_MIXED_NORMS_2013,
  buildCephWigglegram,
  computeExtendedCephIndices,
  computeSnFhCorrections,
} from "@/lib/ceph-extended-analyses";
import {
  PENTA_ARCH_FORMS,
  computeBoltonAnalysis,
  computeLittleIrregularity,
  computePontIndex,
  type ToothWidthsMap,
} from "@/lib/ortho-model-indices";
import type { LandmarkMap } from "@/lib/ceph";

const SYNTHETIC_LANDMARKS: LandmarkMap = {
  S: { x: 200, y: 180 },
  N: { x: 350, y: 170 },
  Po: { x: 170, y: 215 },
  Or: { x: 330, y: 215 },
  A: { x: 345, y: 265 },
  B: { x: 332, y: 340 },
  Pog: { x: 338, y: 375 },
  Gn: { x: 334, y: 388 },
  Me: { x: 322, y: 392 },
  Go: { x: 210, y: 345 },
  Ar: { x: 192, y: 250 },
  Ba: { x: 165, y: 265 },
  ANS: { x: 355, y: 252 },
  PNS: { x: 245, y: 254 },
  U1: { x: 360, y: 295 },
  U1A: { x: 342, y: 260 },
  L1: { x: 354, y: 298 },
  L1A: { x: 336, y: 335 },
  OcclA: { x: 352, y: 296 },
  OcclP: { x: 265, y: 292 },
  Prn: { x: 392, y: 238 },
  Sn: { x: 370, y: 256 },
  Ls: { x: 378, y: 282 },
  Li: { x: 374, y: 312 },
  PogS: { x: 362, y: 374 },
};

const SYNTHETIC_TOOTH_WIDTHS: ToothWidthsMap = {
  16: 10.5, 15: 6.8, 14: 7.0, 13: 7.8, 12: 6.7, 11: 8.6,
  21: 8.6, 22: 6.7, 23: 7.8, 24: 7.0, 25: 6.8, 26: 10.5,
  36: 11.0, 35: 7.1, 34: 7.0, 33: 6.8, 32: 5.9, 31: 5.4,
  41: 5.4, 42: 5.9, 43: 6.8, 44: 7.0, 45: 7.1, 46: 11.0,
};

describe("OrisCeph-Rx3 & Dolphin cephalometric and dental cast extensions", () => {
  it("transforms cubic-Bezier anatomical templates cleanly via 2-point similarity transform", () => {
    const p1 = { x: 100, y: 100 };
    const p2 = { x: 200, y: 100 };
    const anchor1 = { x: 0, y: 0 };
    const anchor2 = { x: 10, y: 0 };
    const mid = transformTemplatePoint({ x: 5, y: 0 }, anchor1, anchor2, p1, p2);
    expect(mid.x).toBeCloseTo(150, 5);
    expect(mid.y).toBeCloseTo(100, 5);

    const contours = buildAnatomicalContours(SYNTHETIC_LANDMARKS);
    expect(contours.length).toBeGreaterThanOrEqual(7);
    const ids = contours.map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "symphysis",
        "maxilla",
        "cranial_base",
        "upper_incisor",
        "lower_incisor",
        "mandible_ar",
        "orbit",
        "soft_profile",
      ]),
    );
    for (const c of contours) {
      expect(c.d).toMatch(/^M [\d.-]+ [\d.-]+ C /);
    }
  });

  it("computes Cairo University (Dec. 2013) SN/FH orientation corrections and extended aesthetic indices", () => {
    expect(CAIRO_ADULT_NORMS_2013.entries.length).toBeGreaterThanOrEqual(20);
    expect(CAIRO_MIXED_NORMS_2013.entries.length).toBeGreaterThanOrEqual(12);

    const snFh = computeSnFhCorrections(SYNTHETIC_LANDMARKS);
    expect(snFh.snFhAngle).not.toBeNull();
    expect(snFh.referenceAngle).toBe(7);
    expect(snFh.rows).toHaveLength(5);
    const snaRow = snFh.rows.find((r) => r.code === "SNA_CRRCTD");
    expect(snaRow?.raw).not.toBeNull();
    expect(snaRow?.corrected).not.toBeNull();

    const extended = computeExtendedCephIndices(SYNTHETIC_LANDMARKS, 0.25);
    expect(extended).toHaveLength(8);
    const mma = extended.find((m) => m.code === "MMA");
    expect(mma?.value).not.toBeNull();
    const nlaU = extended.find((m) => m.code === "NLA_UPPER");
    expect(nlaU?.value).not.toBeNull();

    const measuredMap = new Map<string, number | null>([
      ["SNA", 83.0],
      ["SNB", 80.0],
      ["ANB", 3.0],
    ]);
    const wiggle = buildCephWigglegram(measuredMap, CAIRO_ADULT_NORMS_2013);
    expect(wiggle.length).toBe(CAIRO_ADULT_NORMS_2013.entries.length);
    const snaWiggle = wiggle.find((w) => w.code === "SNA");
    expect(snaWiggle?.zScore).toBeCloseTo(0, 1);
    expect(snaWiggle?.status).toBe("normal");
  });

  it("computes Bolton 6-6 & 3-3 ratios, Pont arch widths, Little irregularity, and PentaArch templates", () => {
    const bolton = computeBoltonAnalysis(SYNTHETIC_TOOTH_WIDTHS);
    expect(bolton.sumUpper12Mm).toBeCloseTo(94.8, 1);
    expect(bolton.sumLower12Mm).toBeCloseTo(86.4, 1);
    expect(bolton.overallRatioPercent).toBeCloseTo(91.14, 1);
    expect(bolton.anteriorRatioPercent).toBeCloseTo(78.35, 1);

    const pont = computePontIndex(SYNTHETIC_TOOTH_WIDTHS, 36.5, 46.5);
    expect(pont.sumUpperIncisorsMm).toBeCloseTo(30.6, 1);
    expect(pont.idealPremolarWidthMm).toBeCloseTo(38.3, 1);
    expect(pont.idealMolarWidthMm).toBeCloseTo(47.8, 1);
    expect(pont.premolarDiscrepancyMm).toBeCloseTo(36.5 - 38.3, 1);

    const little = computeLittleIrregularity({
      "43-42": 0.8,
      "42-41": 1.1,
      "41-31": 1.4,
      "31-32": 0.9,
      "32-33": 0.6,
    });
    expect(little.totalMm).toBeCloseTo(4.8, 1);
    expect(little.grade).toBe("moderate");

    expect(PENTA_ARCH_FORMS).toHaveLength(5);
    for (const form of PENTA_ARCH_FORMS) {
      expect(form.svgPath).toMatch(/^M [\d.-]+ [\d.-]+ C /);
    }
  });
});
