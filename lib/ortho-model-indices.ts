/**
 * حسابات نماذج الأسنان ومؤشرات القوس السني (OrisCeph Rx3 ModelliAdv & PentaArch).
 *
 * مستخلصة ومكيّفة رياضياً من:
 * - `OrisCephDB/Methods/EN/ModelliAdv.xml` (Bolton 6-6 & 3-3, Pont's Index, Little's Irregularity Index)
 * - `Templates/PentaArc*.xml` (منحنيات أقواس PentaArch الخمسة: Normal, Ovoid, Tapered, Narrow Ovoid, Narrow Tapered)
 *
 * وحدة حسابية نقية للمراجعة السريرية المساعدة؛ لا تغيّر سجل المسافات المختوم (`ortho-space-ledger.ts`).
 */

export const UPPER_MESIODISTAL_TEETH = [16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26] as const;
export const LOWER_MESIODISTAL_TEETH = [36, 35, 34, 33, 32, 31, 41, 42, 43, 44, 45, 46] as const;
export const UPPER_ANTERIOR_TEETH = [13, 12, 11, 21, 22, 23] as const;
export const LOWER_ANTERIOR_TEETH = [33, 32, 31, 41, 42, 43] as const;
export const UPPER_INCISOR_TEETH = [12, 11, 21, 22] as const;

export type ToothWidthsMap = Partial<Record<number, number>>;

export interface BoltonAnalysisResult {
  sumUpper12Mm: number | null;
  sumLower12Mm: number | null;
  overallRatioPercent: number | null;
  overallNormPercent: 91.3;
  overallSdPercent: 1.91;
  overallExcessArch: "upper" | "lower" | "balanced" | null;
  overallExcessMm: number | null;

  sumUpper6Mm: number | null;
  sumLower6Mm: number | null;
  anteriorRatioPercent: number | null;
  anteriorNormPercent: 77.2;
  anteriorSdPercent: 1.65;
  anteriorExcessArch: "upper" | "lower" | "balanced" | null;
  anteriorExcessMm: number | null;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;

function sumTeeth(widths: ToothWidthsMap, teeth: readonly number[]): number | null {
  let total = 0;
  for (const tooth of teeth) {
    const w = widths[tooth];
    if (typeof w !== "number" || !Number.isFinite(w) || w <= 0 || w > 25) return null;
    total += w;
  }
  return r2(total);
}

/**
 * حساب مؤشر بولتون الكلي (6–6) والأمامي (3–3) ومقدار الزيادة السنية بالمليمتر
 * وفق معادلات `ModelliAdv.xml` (Bolton 1958: Overall = 91.3% ± 1.91%, Anterior = 77.2% ± 1.65%).
 */
export function computeBoltonAnalysis(widths: ToothWidthsMap): BoltonAnalysisResult {
  const sumUpper6Mm = sumTeeth(widths, UPPER_ANTERIOR_TEETH);
  const sumLower6Mm = sumTeeth(widths, LOWER_ANTERIOR_TEETH);
  const sumUpper12Mm = sumTeeth(widths, UPPER_MESIODISTAL_TEETH);
  const sumLower12Mm = sumTeeth(widths, LOWER_MESIODISTAL_TEETH);

  let overallRatioPercent: number | null = null;
  let overallExcessArch: BoltonAnalysisResult["overallExcessArch"] = null;
  let overallExcessMm: number | null = null;

  if (sumUpper12Mm !== null && sumLower12Mm !== null && sumUpper12Mm > 0) {
    overallRatioPercent = r2((sumLower12Mm / sumUpper12Mm) * 100);
    const idealLower = sumUpper12Mm * 0.913;
    const idealUpper = sumLower12Mm / 0.913;
    if (Math.abs(overallRatioPercent - 91.3) <= 0.5) {
      overallExcessArch = "balanced";
      overallExcessMm = 0;
    } else if (overallRatioPercent > 91.3) {
      overallExcessArch = "lower";
      overallExcessMm = r1(sumLower12Mm - idealLower);
    } else {
      overallExcessArch = "upper";
      overallExcessMm = r1(sumUpper12Mm - idealUpper);
    }
  }

  let anteriorRatioPercent: number | null = null;
  let anteriorExcessArch: BoltonAnalysisResult["anteriorExcessArch"] = null;
  let anteriorExcessMm: number | null = null;

  if (sumUpper6Mm !== null && sumLower6Mm !== null && sumUpper6Mm > 0) {
    anteriorRatioPercent = r2((sumLower6Mm / sumUpper6Mm) * 100);
    const idealLower6 = sumUpper6Mm * 0.772;
    const idealUpper6 = sumLower6Mm / 0.772;
    if (Math.abs(anteriorRatioPercent - 77.2) <= 0.5) {
      anteriorExcessArch = "balanced";
      anteriorExcessMm = 0;
    } else if (anteriorRatioPercent > 77.2) {
      anteriorExcessArch = "lower";
      anteriorExcessMm = r1(sumLower6Mm - idealLower6);
    } else {
      anteriorExcessArch = "upper";
      anteriorExcessMm = r1(sumUpper6Mm - idealUpper6);
    }
  }

  return {
    sumUpper12Mm,
    sumLower12Mm,
    overallRatioPercent,
    overallNormPercent: 91.3,
    overallSdPercent: 1.91,
    overallExcessArch,
    overallExcessMm,
    sumUpper6Mm,
    sumLower6Mm,
    anteriorRatioPercent,
    anteriorNormPercent: 77.2,
    anteriorSdPercent: 1.65,
    anteriorExcessArch,
    anteriorExcessMm,
  };
}

export interface PontIndexResult {
  sumUpperIncisorsMm: number | null;
  idealPremolarWidthMm: number | null;
  idealMolarWidthMm: number | null;
  measuredPremolarWidthMm: number | null;
  measuredMolarWidthMm: number | null;
  premolarDiscrepancyMm: number | null;
  molarDiscrepancyMm: number | null;
}

/**
 * حساب مؤشر بونت لعرض القوس السني (Pont's Index — `ModelliAdv.xml` gr2):
 * العرض المثالي عند الضواحك الأولى = (مجموع القواطع العلوية الأربعة × 100) / 80
 * العرض المثالي عند الأرحاء الأولى = (مجموع القواطع العلوية الأربعة × 100) / 64
 */
export function computePontIndex(
  widths: ToothWidthsMap,
  measuredPremolarWidthMm: number | null = null,
  measuredMolarWidthMm: number | null = null,
): PontIndexResult {
  const si = sumTeeth(widths, UPPER_INCISOR_TEETH);
  if (si === null) {
    return {
      sumUpperIncisorsMm: null,
      idealPremolarWidthMm: null,
      idealMolarWidthMm: null,
      measuredPremolarWidthMm,
      measuredMolarWidthMm,
      premolarDiscrepancyMm: null,
      molarDiscrepancyMm: null,
    };
  }
  const idealPremolarWidthMm = r1((si * 100) / 80);
  const idealMolarWidthMm = r1((si * 100) / 64);
  const validMeasured = (v: number | null) => (v !== null && Number.isFinite(v) && v > 0 ? r1(v) : null);
  const mp = validMeasured(measuredPremolarWidthMm);
  const mm = validMeasured(measuredMolarWidthMm);
  return {
    sumUpperIncisorsMm: si,
    idealPremolarWidthMm,
    idealMolarWidthMm,
    measuredPremolarWidthMm: mp,
    measuredMolarWidthMm: mm,
    premolarDiscrepancyMm: mp !== null ? r1(mp - idealPremolarWidthMm) : null,
    molarDiscrepancyMm: mm !== null ? r1(mm - idealMolarWidthMm) : null,
  };
}

export const LITTLE_CONTACT_KEYS = ["43-42", "42-41", "41-31", "31-32", "32-33"] as const;
export type LittleContactKey = typeof LITTLE_CONTACT_KEYS[number];

export interface LittleIrregularityResult {
  totalMm: number | null;
  grade: "minimal" | "mild" | "moderate" | "severe" | "very_severe" | null;
  labelAr: string;
}

/**
 * حساب مؤشر ليتل لعدم الانتظام الأمامي السفلي (Little's Irregularity Index — `ModelliAdv.xml` gr4).
 */
export function computeLittleIrregularity(
  displacements: Partial<Record<LittleContactKey, number>>,
): LittleIrregularityResult {
  let sum = 0;
  for (const key of LITTLE_CONTACT_KEYS) {
    const v = displacements[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 30) {
      return { totalMm: null, grade: null, labelAr: "أكمل مسافات نقاط التماس الخمس (43–33)" };
    }
    sum += v;
  }
  const totalMm = r1(sum);
  if (totalMm < 1) return { totalMm, grade: "minimal", labelAr: "انتظام مثالي / شبه مثالي (0–1 مم)" };
  if (totalMm < 4) return { totalMm, grade: "mild", labelAr: "عدم انتظام طفيف (1–3 مم)" };
  if (totalMm < 7) return { totalMm, grade: "moderate", labelAr: "عدم انتظام متوسط (4–6 مم)" };
  if (totalMm < 10) return { totalMm, grade: "severe", labelAr: "ازدحام وعدم انتظام شديد (7–9 مم)" };
  return { totalMm, grade: "very_severe", labelAr: "ازدحام وعدم انتظام شديد جدًا (≥10 مم)" };
}

export type PentaArchFormId = "normal" | "ovoid" | "tapered" | "narrow_ovoid" | "narrow_tapered";

export interface PentaArchFormDef {
  id: PentaArchFormId;
  labelAr: string;
  labelEn: string;
  anteriorCurvatureRatio: number;
  canineWidthFactor: number;
  molarWidthFactor: number;
  /** SVG cubic Bézier path in a `200 x 180` viewBox representing the OrisCeph PentaArch curve. */
  svgPath: string;
}

/**
 * قوالب أشكال القوس السني الخمسة من OrisCeph Rx3 (`Templates/PentaArc*.xml`).
 */
export const PENTA_ARCH_FORMS: readonly PentaArchFormDef[] = [
  {
    id: "normal",
    labelAr: "قوس قياسي متوازن (Normal Arch)",
    labelEn: "PentaArch Normal",
    anteriorCurvatureRatio: 1.0,
    canineWidthFactor: 1.0,
    molarWidthFactor: 1.0,
    svgPath: "M 24 164 C 24 108, 34 62, 58 36 C 76 18, 124 18, 142 36 C 166 62, 176 108, 176 164",
  },
  {
    id: "ovoid",
    labelAr: "قوس بيضوي عريض (Ovoid Arch)",
    labelEn: "PentaArch Ovoid",
    anteriorCurvatureRatio: 1.08,
    canineWidthFactor: 1.05,
    molarWidthFactor: 1.04,
    svgPath: "M 20 164 C 16 102, 28 54, 52 30 C 74 14, 126 14, 148 30 C 172 54, 184 102, 180 164",
  },
  {
    id: "tapered",
    labelAr: "قوس مستدق مثلثي (Tapered Arch)",
    labelEn: "PentaArch Tapered",
    anteriorCurvatureRatio: 0.88,
    canineWidthFactor: 0.92,
    molarWidthFactor: 0.98,
    svgPath: "M 26 164 C 30 114, 48 68, 74 28 C 90 10, 110 10, 126 28 C 152 68, 170 114, 174 164",
  },
  {
    id: "narrow_ovoid",
    labelAr: "قوس بيضوي ضيق (Narrow Ovoid)",
    labelEn: "PentaArch Narrow Ovoid",
    anteriorCurvatureRatio: 0.96,
    canineWidthFactor: 0.94,
    molarWidthFactor: 0.92,
    svgPath: "M 34 164 C 32 106, 42 58, 64 34 C 82 18, 118 18, 136 34 C 158 58, 168 106, 166 164",
  },
  {
    id: "narrow_tapered",
    labelAr: "قوس مستدق ضيق (Narrow Tapered)",
    labelEn: "PentaArch Narrow Tapered",
    anteriorCurvatureRatio: 0.84,
    canineWidthFactor: 0.88,
    molarWidthFactor: 0.9,
    svgPath: "M 36 164 C 40 116, 56 70, 78 30 C 92 12, 108 12, 122 30 C 144 70, 160 116, 164 164",
  },
];
