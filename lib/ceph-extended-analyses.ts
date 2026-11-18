/**
 * التحليلات السيفالومترية الموسّعة ومعايير الجامعات العربية (OrisCeph Rx3 / Dolphin / Cairo Norms).
 *
 * مستخلصة من ملفات المعايير السريرية في:
 * - `cairo university ceph analysis and norms ver 12-2013.xml` (Salem-Monaser-Rian, Dec. 2013)
 * - `logbook version (short) mixed dentition ver 12-2013.xml` (EMN Mixed Dentition Logbook)
 * - `EST_LAT1.xml` & `EST_FR1.xml` (Powell Aesthetic Triangle & Legan Soft-Tissue Analysis)
 *
 * تعمل هذه الوحدة كطبقة تحليلية مرجعية مساندة وخالصة رياضياً فوق خريطة المعالم
 * والقياسات المحسوبة دون المساس بمحرك الاعتماد الأساسي (`lib/ceph.ts`) أو بصمته.
 */

import {
  angleAtVertex,
  angleBetween,
  cephHandedness,
  isFiniteCephPoint,
  lateralOffset,
  pixelsToMm,
  round1,
  vec,
  type LandmarkCode,
  type LandmarkMap,
  type Pt,
} from "./ceph";

export type RegionalNormSetId = "cairo_adult_2013" | "cairo_mixed_2013";

export interface RegionalNormEntry {
  code: string;
  labelAr: string;
  labelEn: string;
  category: "skeletal_ap" | "skeletal_vertical" | "dental" | "soft_tissue";
  unit: "°" | "mm" | "%";
  mean: number;
  sd: number;
  lowLabelAr: string;
  normalLabelAr: string;
  highLabelAr: string;
}

export interface RegionalNormSet {
  id: RegionalNormSetId;
  nameAr: string;
  nameEn: string;
  citation: string;
  entries: readonly RegionalNormEntry[];
}

/**
 * معايير جامعة القاهرة للبالغين العرب (Egyptian Adult Norms Dec. 2013 — Salem, Monaser, Rian).
 */
export const CAIRO_ADULT_NORMS_2013: RegionalNormSet = {
  id: "cairo_adult_2013",
  nameAr: "معيار جامعة القاهرة للبالغين (العرب / مصر 2013)",
  nameEn: "Cairo University Adult Norms (Dec. 2013)",
  citation: "Cairo University Orthodontics Dept. Diagnostic Sheet (Salem, Monaser & Rian, v12.2013)",
  entries: [
    { code: "SNA", labelAr: "SNA — موضع الفك العلوي السهمي", labelEn: "SNA°", category: "skeletal_ap", unit: "°", mean: 83, sd: 2, lowLabelAr: "تراجع الفك العلوي", normalLabelAr: "موضع سهمي طبيعي للفك العلوي", highLabelAr: "بروز الفك العلوي" },
    { code: "SNB", labelAr: "SNB — موضع الفك السفلي السهمي", labelEn: "SNB°", category: "skeletal_ap", unit: "°", mean: 80, sd: 2, lowLabelAr: "تراجع الفك السفلي", normalLabelAr: "موضع سهمي طبيعي للفك السفلي", highLabelAr: "تقدم الفك السفلي" },
    { code: "ANB", labelAr: "ANB — العلاقة الفكية السهمية", labelEn: "ANB° (Steiner)", category: "skeletal_ap", unit: "°", mean: 3, sd: 2, lowLabelAr: "ميل هيكلي للصنف الثالث", normalLabelAr: "علاقة هيكلية صنف أول", highLabelAr: "ميل هيكلي للصنف الثاني" },
    { code: "SND", labelAr: "SND — مركز ارتفاق الذقن", labelEn: "SND°", category: "skeletal_ap", unit: "°", mean: 77, sd: 3, lowLabelAr: "تراجع الفك السفلي", normalLabelAr: "موضع طبيعي للارتفاق", highLabelAr: "تقدم الفك السفلي" },
    { code: "WITS", labelAr: "Wits — تقييم ويتس على مستوى الإطباق", labelEn: "AO-BO mm (Wits)", category: "skeletal_ap", unit: "mm", mean: 0.3, sd: 2.6, lowLabelAr: "ميل للصنف الثالث (مقعر)", normalLabelAr: "توازن سهمي على الإطباق", highLabelAr: "ميل للصنف الثاني (محدب)" },
    { code: "A_NPERP", labelAr: "A-Nv — بعد A عن عمود نازيون", labelEn: "A-Nv mm (McNamara)", category: "skeletal_ap", unit: "mm", mean: 0, sd: 2, lowLabelAr: "تراجع الفك العلوي", normalLabelAr: "متوازن على عمود N", highLabelAr: "تقدم الفك العلوي" },
    { code: "MAX_LEN", labelAr: "Co-A — الطول الفعال للفك العلوي", labelEn: "Effective Midface (Co-A)", category: "skeletal_ap", unit: "mm", mean: 91, sd: 4, lowLabelAr: "نقص طول الفك العلوي", normalLabelAr: "طول فك علوي طبيعي", highLabelAr: "زيادة طول الفك العلوي" },
    { code: "MAND_LEN", labelAr: "Co-Gn — الطول الفعال للفك السفلي", labelEn: "Mandibular Length (Co-Gn)", category: "skeletal_ap", unit: "mm", mean: 123, sd: 6, lowLabelAr: "صغر الفك السفلي", normalLabelAr: "طول فك سفلي طبيعي", highLabelAr: "كبر الفك السفلي" },
    { code: "FMA", labelAr: "FMA — مستوى الفك السفلي مع فرانكفورت", labelEn: "FMA°", category: "skeletal_vertical", unit: "°", mean: 25, sd: 3, lowLabelAr: "نمو أفقي / عضة عميقة هيكلية", normalLabelAr: "نمط عمودي متوازن", highLabelAr: "نمو عمودي / عضة مفتوحة هيكلية" },
    { code: "SNGOGN", labelAr: "MP/SN — مستوى الفك السفلي مع قاعدة الجمجمة", labelEn: "MP/SN°", category: "skeletal_vertical", unit: "°", mean: 32, sd: 5, lowLabelAr: "دوران عكس عقارب الساعة (Low Angle)", normalLabelAr: "ميل فكي طبيعي", highLabelAr: "دوران مع عقارب الساعة (High Angle)" },
    { code: "YAXIS_FH", labelAr: "Y-Axis — محور النمو S-Gn مع FH", labelEn: "S-Gn / FH°", category: "skeletal_vertical", unit: "°", mean: 59, sd: 3, lowLabelAr: "نمو أفقي (Low Angle)", normalLabelAr: "اتجاه نمو متوازن", highLabelAr: "نمو عمودي (High Angle)" },
    { code: "JARABAK", labelAr: "Jarabak — نسبة الارتفاع الخلفي للأمامي", labelEn: "(S-Go / N-Me) * 100", category: "skeletal_vertical", unit: "%", mean: 67, sd: 3, lowLabelAr: "ميل للعضة المفتوحة الهيكلية", normalLabelAr: "نسبة ارتفاعات متوازنة", highLabelAr: "ميل للعضة العميقة الهيكلية" },
    { code: "U1_PP", labelAr: "U1/PP — ميل القاطع العلوي للمستوى الحنكي", labelEn: "U1/PP°", category: "dental", unit: "°", mean: 112, sd: 5, lowLabelAr: "ميل حنكي للقاطع العلوي", normalLabelAr: "ميل طبيعي للقاطع العلوي", highLabelAr: "بروز وميل شفوي للقاطع العلوي" },
    { code: "U1NA_A", labelAr: "U1/NA — زاوية القاطع العلوي مع NA", labelEn: "U1/NA°", category: "dental", unit: "°", mean: 20, sd: 5, lowLabelAr: "ميل حنكي للقاطع العلوي", normalLabelAr: "ميل طبيعي مع NA", highLabelAr: "ميل شفوي للقاطع العلوي" },
    { code: "U1NA_D", labelAr: "U1-NA — موضع القاطع العلوي أمام NA", labelEn: "Is-NA mm", category: "dental", unit: "mm", mean: 2, sd: 2, lowLabelAr: "تراجع القاطع العلوي", normalLabelAr: "موضع طبيعي للقاطع العلوي", highLabelAr: "تقدم القاطع العلوي" },
    { code: "IMPA", labelAr: "L1/MP — ميل القاطع السفلي لمستوى الفك (IMPA)", labelEn: "L1/MP° (IMPA)", category: "dental", unit: "°", mean: 98, sd: 6, lowLabelAr: "ميل لساني للقاطع السفلي", normalLabelAr: "ميل طبيعي للقاطع السفلي (العرب 98°±6°)", highLabelAr: "بروز وميل شفوي للقاطع السفلي" },
    { code: "L1NB_A", labelAr: "L1/NB — زاوية القاطع السفلي مع NB", labelEn: "L1/NB°", category: "dental", unit: "°", mean: 30, sd: 5, lowLabelAr: "ميل لساني للقاطع السفلي", normalLabelAr: "زاوية طبيعية مع NB", highLabelAr: "ميل شفوي للقاطع السفلي" },
    { code: "L1NB_D", labelAr: "L1-NB — بعد القاطع السفلي عن NB", labelEn: "Ii-NB mm", category: "dental", unit: "mm", mean: 6, sd: 2, lowLabelAr: "تراجع القاطع السفلي", normalLabelAr: "موضع طبيعي للقاطع السفلي", highLabelAr: "تقدم القاطع السفلي" },
    { code: "L1_APOG", labelAr: "L1-APog — بعد القاطع السفلي عن خط A-Pog", labelEn: "Ii-APog mm", category: "dental", unit: "mm", mean: 5, sd: 3, lowLabelAr: "تراجع القاطع السفلي خلف A-Pog", normalLabelAr: "موضع متوازن على A-Pog", highLabelAr: "تقدم القاطع السفلي أمام A-Pog" },
    { code: "INTER", labelAr: "U1/L1 — الزاوية بين القاطعين", labelEn: "Interincisal Angle (U1/L1°)", category: "dental", unit: "°", mean: 128, sd: 5, lowLabelAr: "بروز قاطعي ثنائي (Bimaxillary Protrusion)", normalLabelAr: "زاوية قاطعية متوازنة", highLabelAr: "تراجع قاطعي (Retroclination)" },
    { code: "E_LINE_UL", labelAr: "Ls-ELine — الشفة العليا لخط التجميل", labelEn: "Ls to E-Line mm", category: "soft_tissue", unit: "mm", mean: -1, sd: 3, lowLabelAr: "تراجع الشفة العليا", normalLabelAr: "موضع طبيعي للشفة العليا", highLabelAr: "بروز الشفة العليا" },
    { code: "E_LINE_LL", labelAr: "Li-ELine — الشفة السفلى لخط التجميل", labelEn: "Li to E-Line mm", category: "soft_tissue", unit: "mm", mean: 1, sd: 2, lowLabelAr: "تراجع الشفة السفلى", normalLabelAr: "موضع طبيعي للشفة السفلى", highLabelAr: "بروز الشفة السفلى" },
    { code: "NASOLABIAL", labelAr: "NLA — الزاوية الأنفية الشفوية", labelEn: "Nasolabial Angle°", category: "soft_tissue", unit: "°", mean: 102, sd: 8, lowLabelAr: "زاوية أنفية شفوية حادة", normalLabelAr: "زاوية أنفية شفوية متوازنة", highLabelAr: "زاوية أنفية شفوية منفرجة" },
  ],
};

/**
 * معايير الإطباق المختلط للأطفال واليافعين (EMN Mixed Dentition Logbook v12.2013).
 */
export const CAIRO_MIXED_NORMS_2013: RegionalNormSet = {
  id: "cairo_mixed_2013",
  nameAr: "معيار الإطباق المختلط واليافعين (Cairo Mixed Dentition 2013)",
  nameEn: "Cairo Mixed Dentition Logbook Norms (Dec. 2013)",
  citation: "Cairo University Orthodontics Dept. Mixed Dentition Logbook (v12.2013)",
  entries: [
    { code: "SNA", labelAr: "SNA — موضع الفك العلوي السهمي", labelEn: "SNA°", category: "skeletal_ap", unit: "°", mean: 81, sd: 2, lowLabelAr: "تراجع الفك العلوي", normalLabelAr: "موضع سهمي طبيعي", highLabelAr: "بروز الفك العلوي" },
    { code: "SNB", labelAr: "SNB — موضع الفك السفلي السهمي", labelEn: "SNB°", category: "skeletal_ap", unit: "°", mean: 77.5, sd: 2, lowLabelAr: "تراجع الفك السفلي", normalLabelAr: "موضع سهمي طبيعي لليافع", highLabelAr: "تقدم الفك السفلي" },
    { code: "ANB", labelAr: "ANB — العلاقة الفكية السهمية", labelEn: "ANB°", category: "skeletal_ap", unit: "°", mean: 3.5, sd: 2, lowLabelAr: "ميل للصنف الثالث", normalLabelAr: "علاقة هيكلية طبيعية للإطباق المختلط", highLabelAr: "ميل للصنف الثاني" },
    { code: "WITS", labelAr: "Wits — تقييم ويتس", labelEn: "AO-BO mm (Wits)", category: "skeletal_ap", unit: "mm", mean: 0, sd: 2, lowLabelAr: "ميل للصنف الثالث", normalLabelAr: "توازن سهمي", highLabelAr: "ميل للصنف الثاني" },
    { code: "MAX_LEN", labelAr: "Co-A — طول الفك العلوي لليافع", labelEn: "Co-A mm", category: "skeletal_ap", unit: "mm", mean: 82, sd: 3.5, lowLabelAr: "نقص طول الفك العلوي", normalLabelAr: "طول طبيعي للإطباق المختلط", highLabelAr: "زيادة طول الفك العلوي" },
    { code: "MAND_LEN", labelAr: "Co-Gn — طول الفك السفلي لليافع", labelEn: "Co-Gn mm", category: "skeletal_ap", unit: "mm", mean: 105, sd: 4.5, lowLabelAr: "صغر الفك السفلي", normalLabelAr: "طول طبيعي للإطباق المختلط", highLabelAr: "كبر الفك السفلي" },
    { code: "FMA", labelAr: "FMA — مستوى الفك السفلي مع فرانكفورت", labelEn: "FMA°", category: "skeletal_vertical", unit: "°", mean: 26, sd: 3, lowLabelAr: "نمو أفقي", normalLabelAr: "نمط عمودي متوازن", highLabelAr: "نمو عمودي" },
    { code: "SNGOGN", labelAr: "MP/SN — انحدار الفك السفلي", labelEn: "MP/SN°", category: "skeletal_vertical", unit: "°", mean: 33, sd: 4, lowLabelAr: "زاوية منخفضة", normalLabelAr: "انحدار طبيعي", highLabelAr: "زاوية مرتفعة" },
    { code: "JARABAK", labelAr: "Jarabak — نسبة الارتفاع الخلفي للأمامي", labelEn: "Jarabak %", category: "skeletal_vertical", unit: "%", mean: 64, sd: 3, lowLabelAr: "نمو عمودي", normalLabelAr: "نسبة متوازنة", highLabelAr: "نمو أفقي" },
    { code: "U1_PP", labelAr: "U1/PP — ميل القاطع العلوي للحنك", labelEn: "U1/PP°", category: "dental", unit: "°", mean: 111, sd: 5, lowLabelAr: "ميل حنكي", normalLabelAr: "ميل طبيعي", highLabelAr: "بروز شفوي" },
    { code: "IMPA", labelAr: "L1/MP — ميل القاطع السفلي (IMPA)", labelEn: "IMPA°", category: "dental", unit: "°", mean: 95, sd: 5, lowLabelAr: "ميل لساني", normalLabelAr: "ميل طبيعي", highLabelAr: "بروز شفوي" },
    { code: "INTER", labelAr: "U1/L1 — الزاوية بين القاطعين", labelEn: "U1/L1°", category: "dental", unit: "°", mean: 126, sd: 6, lowLabelAr: "بروز قاطعي ثنائي", normalLabelAr: "زاوية متوازنة", highLabelAr: "تراجع قاطعي" },
    { code: "NASOLABIAL", labelAr: "NLA — الزاوية الأنفية الشفوية", labelEn: "Nasolabial Angle°", category: "soft_tissue", unit: "°", mean: 104, sd: 8, lowLabelAr: "زاوية حادة", normalLabelAr: "زاوية متوازنة", highLabelAr: "زاوية منفرجة" },
  ],
};

export const REGIONAL_NORM_SETS: Record<RegionalNormSetId, RegionalNormSet> = {
  cairo_adult_2013: CAIRO_ADULT_NORMS_2013,
  cairo_mixed_2013: CAIRO_MIXED_NORMS_2013,
};

export interface SnFhCorrectionRow {
  code: string;
  labelAr: string;
  raw: number | null;
  corrected: number | null;
  cairoMean: number;
  cairoSd: number;
  formulaNote: string;
}

export interface SnFhCorrectionReport {
  snFhAngle: number | null;
  referenceAngle: 7;
  deviationFromSeven: number | null;
  correctionNeeded: boolean;
  rows: SnFhCorrectionRow[];
}

const has = (L: LandmarkMap, ...codes: LandmarkCode[]) => codes.every((c) => isFiniteCephPoint(L[c]));
const pt = (L: LandmarkMap, code: LandmarkCode): Pt => L[code] as Pt;

/**
 * حساب زاوية SN/FH وتصحيحات Eastman / جامعة القاهرة للقياسات المعتمدة على ميل خط SN
 * (المستخرجة حرفياً من `cairo university ceph analysis and norms ver 12-2013.xml`).
 */
export function computeSnFhCorrections(L: LandmarkMap): SnFhCorrectionReport {
  const snFhRaw = has(L, "S", "N", "Po", "Or")
    ? round1(angleBetween(vec(pt(L, "S"), pt(L, "N")), vec(pt(L, "Po"), pt(L, "Or"))))
    : null;
  const snFhAngle = snFhRaw !== null && Number.isFinite(snFhRaw) ? snFhRaw : null;
  const delta = snFhAngle !== null ? round1(snFhAngle - 7) : null;

  const rawSna = has(L, "S", "N", "A") ? round1(angleAtVertex(pt(L, "N"), pt(L, "S"), pt(L, "A"))) : null;
  const rawSnb = has(L, "S", "N", "B") ? round1(angleAtVertex(pt(L, "N"), pt(L, "S"), pt(L, "B"))) : null;
  const rawSnd = has(L, "S", "N", "D") ? round1(angleAtVertex(pt(L, "N"), pt(L, "S"), pt(L, "D"))) : null;
  const rawPpSn = has(L, "S", "N", "PNS", "ANS")
    ? round1(angleBetween(vec(pt(L, "S"), pt(L, "N")), vec(pt(L, "PNS"), pt(L, "ANS"))))
    : null;
  const rawMpSn = has(L, "S", "N", "Go", "Gn")
    ? round1(angleBetween(vec(pt(L, "S"), pt(L, "N")), vec(pt(L, "Go"), pt(L, "Gn"))))
    : null;

  const addDelta = (val: number | null) => (val !== null && delta !== null && Number.isFinite(val) ? round1(val + delta) : null);
  const subDelta = (val: number | null) => (val !== null && delta !== null && Number.isFinite(val) ? round1(val - delta) : null);

  return {
    snFhAngle,
    referenceAngle: 7,
    deviationFromSeven: delta,
    correctionNeeded: delta !== null && Math.abs(delta) >= 0.5,
    rows: [
      {
        code: "SNA_CRRCTD",
        labelAr: "SNA المصححة لميل SN/FH",
        raw: rawSna,
        corrected: addDelta(rawSna),
        cairoMean: 83,
        cairoSd: 2,
        formulaNote: "SNA + (SN/FH − 7°)",
      },
      {
        code: "SNB_CRRCTD",
        labelAr: "SNB المصححة لميل SN/FH",
        raw: rawSnb,
        corrected: addDelta(rawSnb),
        cairoMean: 80,
        cairoSd: 2,
        formulaNote: "SNB + (SN/FH − 7°)",
      },
      {
        code: "SND_CRRCTD",
        labelAr: "SND المصححة لميل SN/FH",
        raw: rawSnd,
        corrected: addDelta(rawSnd),
        cairoMean: 77,
        cairoSd: 3,
        formulaNote: "SND + (SN/FH − 7°)",
      },
      {
        code: "PP_SN_CRRCTD",
        labelAr: "ميل الحنك PP/SN المصحح",
        raw: rawPpSn,
        corrected: subDelta(rawPpSn),
        cairoMean: 9.8,
        cairoSd: 3,
        formulaNote: "PP/SN − (SN/FH − 7°)",
      },
      {
        code: "MP_SN_CRRCTD",
        labelAr: "ميل الفك السفلي MP/SN المصحح",
        raw: rawMpSn,
        corrected: subDelta(rawMpSn),
        cairoMean: 32,
        cairoSd: 5,
        formulaNote: "MP/SN − (SN/FH − 7°)",
      },
    ],
  };
}

export interface ExtendedCephIndex {
  code: string;
  labelAr: string;
  labelEn: string;
  value: number | null;
  unit: "°" | "mm";
  mean: number;
  sd: number;
  source: string;
  interpretationAr: string;
}

/**
 * مؤشرات OrisCeph Rx3 وDolphin الإضافية (زاوية الفكين MMA، تجزئة الزاوية الأنفية الشفوية،
 * تحدب الوجه الرخو لـ Legan، إسقاطات عمود تحت الأنف Sn-Vertical، وزاوية Powell الأنفية الذقنية).
 */
export function computeExtendedCephIndices(L: LandmarkMap, mmPerPixel: number | null): ExtendedCephIndex[] {
  const handedness = cephHandedness(L);
  const scale = mmPerPixel ?? NaN;

  // 1. MMA (Maxillo-Mandibular Angle: ANS-PNS to Go-Me)
  const mma = has(L, "PNS", "ANS", "Go", "Me")
    ? round1(angleBetween(vec(pt(L, "PNS"), pt(L, "ANS")), vec(pt(L, "Go"), pt(L, "Me"))))
    : null;

  // 2. Upper & Lower halves of Nasolabial Angle relative to FH-parallel through Sn
  let nlaUpper: number | null = null;
  let nlaLower: number | null = null;
  if (has(L, "Po", "Or", "Sn", "Prn", "Ls")) {
    const fhVec = vec(pt(L, "Po"), pt(L, "Or"));
    const snPrn = vec(pt(L, "Sn"), pt(L, "Prn"));
    const snLs = vec(pt(L, "Sn"), pt(L, "Ls"));
    const u = round1(angleBetween(fhVec, snPrn));
    const l = round1(angleBetween(fhVec, snLs));
    if (Number.isFinite(u)) nlaUpper = u;
    if (Number.isFinite(l)) nlaLower = l;
  }

  // 3. Soft-Tissue Facial Convexity Angle (N - Sn - PogS)
  const softConvexity = has(L, "N", "Sn", "PogS")
    ? round1(angleAtVertex(pt(L, "Sn"), pt(L, "N"), pt(L, "PogS")))
    : null;

  // 4. Powell Aesthetic Triangle — Nasomental Angle (N-Prn to Prn-PogS)
  const powellNasomental = has(L, "N", "Prn", "PogS")
    ? round1(angleAtVertex(pt(L, "Prn"), pt(L, "N"), pt(L, "PogS")))
    : null;

  // 5. Subnasale Vertical (perpendicular to FH through Sn) projections for Ls, Li, PogS
  let snPerpLs: number | null = null;
  let snPerpLi: number | null = null;
  let snPerpPogs: number | null = null;
  if (handedness !== null && has(L, "Po", "Or", "Sn") && Number.isFinite(scale) && scale > 0) {
    const fh = vec(pt(L, "Po"), pt(L, "Or"));
    const sn = pt(L, "Sn");
    const snDown: Pt = { x: sn.x - fh.y * handedness, y: sn.y + fh.x * handedness };
    const signedMm = (target: LandmarkCode) => {
      if (!has(L, target)) return null;
      const px = lateralOffset(pt(L, target), sn, snDown) * handedness;
      const mm = pixelsToMm(px, scale);
      return Number.isFinite(mm) ? round1(mm) : null;
    };
    snPerpLs = signedMm("Ls");
    snPerpLi = signedMm("Li");
    snPerpPogs = signedMm("PogS");
  }

  const classify = (val: number | null, mean: number, sd: number, low: string, norm: string, high: string) => {
    if (val === null || !Number.isFinite(val)) return "بانتظار المعالم اللازمة";
    if (val < mean - sd) return low;
    if (val > mean + sd) return high;
    return norm;
  };

  return [
    {
      code: "MMA",
      labelAr: "زاوية الفكين العمودية (MMA / PP-MP)",
      labelEn: "Maxillo-Mandibular Angle (PP/MP°)",
      value: mma !== null && Number.isFinite(mma) ? mma : null,
      unit: "°",
      mean: 25,
      sd: 3,
      source: "Cairo Univ. / Eastman",
      interpretationAr: classify(mma, 25, 3, "نقص البعد العمودي السفلي (Skeletal Deep Bite)", "توازن عمودي بين الفكين", "زيادة البعد العمودي السفلي (Skeletal Open Bite)"),
    },
    {
      code: "NLA_UPPER",
      labelAr: "الجزء العلوي للزاوية الأنفية الشفوية (ميل الأنف)",
      labelEn: "Columella to Sn-Horizontal°",
      value: nlaUpper,
      unit: "°",
      mean: 25,
      sd: 2,
      source: "Cairo Univ. Soft-Tissue Sheet",
      interpretationAr: classify(nlaUpper, 25, 2, "ميل ذروة الأنف للأسفل (Downturned Nose)", "ميل أنفي طبيعي", "ارتفاع ذروة الأنف للأعلى (Upturned Nose)"),
    },
    {
      code: "NLA_LOWER",
      labelAr: "الجزء السفلي للزاوية الأنفية الشفوية (ميل الشفة العليا)",
      labelEn: "Upper Lip to Sn-Horizontal°",
      value: nlaLower,
      unit: "°",
      mean: 85,
      sd: 5,
      source: "Cairo Univ. Soft-Tissue Sheet",
      interpretationAr: classify(nlaLower, 85, 5, "بروز وميل الشفة العليا للأمام", "ميل طبيعي للشفة العليا", "تراجع الشفة العليا للخلف"),
    },
    {
      code: "SOFT_CONVEXITY",
      labelAr: "زاوية تحدب البروفايل الرخو (N–Sn–PogS)",
      labelEn: "Soft-Tissue Facial Convexity°",
      value: softConvexity !== null && Number.isFinite(softConvexity) ? softConvexity : null,
      unit: "°",
      mean: 165,
      sd: 6,
      source: "Cairo Univ. / Legan & Burstone",
      interpretationAr: classify(softConvexity, 165, 6, "بروفايل رخو محدب (Convex Soft Profile)", "تحدب وجهي رخو متوازن", "بروفايل رخو مقعر (Concave Soft Profile)"),
    },
    {
      code: "POWELL_NM",
      labelAr: "الزاوية الأنفية الذقنية لمثلث Powell الجمالي",
      labelEn: "Powell Nasomental Angle (N–Prn–PogS°)",
      value: powellNasomental !== null && Number.isFinite(powellNasomental) ? powellNasomental : null,
      unit: "°",
      mean: 126,
      sd: 4,
      source: "Powell Aesthetic Triangle (OrisCeph EST_LAT1)",
      interpretationAr: classify(powellNasomental, 126, 4, "بروز أنفي نسبي أو تراجع ذقني", "توازن مثلث Powell الجمالي (120°–132°)", "تسطح ظهر الأنف أو تقدم الذقن"),
    },
    {
      code: "SN_PERP_LS",
      labelAr: "بروز الشفة العليا عن عمود تحت الأنف (Sn-Perp)",
      labelEn: "Upper Lip to Subnasale Vertical (mm)",
      value: snPerpLs,
      unit: "mm",
      mean: 1.5,
      sd: 1.5,
      source: "Bell / OrisCeph EST_LAT1",
      interpretationAr: classify(snPerpLs, 1.5, 1.5, "تراجع الشفة العليا خلف عمود Sn", "بروز طبيعي للشفة العليا", "بروز زائد للشفة العليا أمام عمود Sn"),
    },
    {
      code: "SN_PERP_LI",
      labelAr: "بروز الشفة السفلى عن عمود تحت الأنف (Sn-Perp)",
      labelEn: "Lower Lip to Subnasale Vertical (mm)",
      value: snPerpLi,
      unit: "mm",
      mean: 0,
      sd: 1.5,
      source: "Bell / OrisCeph EST_LAT1",
      interpretationAr: classify(snPerpLi, 0, 1.5, "تراجع الشفة السفلى خلف عمود Sn", "موضع طبيعي للشفة السفلى", "بروز الشفة السفلى أمام عمود Sn"),
    },
    {
      code: "SN_PERP_POGS",
      labelAr: "موضع الذقن الرخو عن عمود تحت الأنف (Sn-Perp)",
      labelEn: "Soft Pogonion to Subnasale Vertical (mm)",
      value: snPerpPogs,
      unit: "mm",
      mean: -3,
      sd: 2,
      source: "Bell / OrisCeph EST_LAT1",
      interpretationAr: classify(snPerpPogs, -3, 2, "تراجع الذقن الرخو", "موضع طبيعي للذقن الرخو", "تقدم الذقن الرخو"),
    },
  ];
}

export interface WigglegramRow {
  code: string;
  labelAr: string;
  category: RegionalNormEntry["category"];
  value: number | null;
  unit: string;
  mean: number;
  sd: number;
  zScore: number | null;
  clampedZ: number | null;
  status: "low" | "normal" | "high" | "missing";
  interpretationAr: string;
}

/**
 * بناء بيانات مخطط الانحراف المعياري البصري (Dolphin / OrisCeph Wigglegram Polygon)
 * لمقارنة قياسات المريض بالمعيار المختار.
 */
export function buildCephWigglegram(
  measuredByCode: ReadonlyMap<string, number | null>,
  normSet: RegionalNormSet = CAIRO_ADULT_NORMS_2013,
): WigglegramRow[] {
  return normSet.entries.map((entry) => {
    const raw = measuredByCode.get(entry.code) ?? null;
    if (raw === null || !Number.isFinite(raw) || entry.sd <= 0) {
      return {
        code: entry.code,
        labelAr: entry.labelAr,
        category: entry.category,
        value: null,
        unit: entry.unit,
        mean: entry.mean,
        sd: entry.sd,
        zScore: null,
        clampedZ: null,
        status: "missing",
        interpretationAr: "غير متاح (ينقص معلم أو معايرة)",
      };
    }
    const z = Math.round(((raw - entry.mean) / entry.sd) * 100) / 100;
    const clampedZ = Math.max(-3.5, Math.min(3.5, z));
    const status = z < -1 ? "low" : z > 1 ? "high" : "normal";
    const interpretationAr = status === "low" ? entry.lowLabelAr : status === "high" ? entry.highLabelAr : entry.normalLabelAr;
    return {
      code: entry.code,
      labelAr: entry.labelAr,
      category: entry.category,
      value: raw,
      unit: entry.unit,
      mean: entry.mean,
      sd: entry.sd,
      zScore: z,
      clampedZ,
      status,
      interpretationAr,
    };
  });
}
