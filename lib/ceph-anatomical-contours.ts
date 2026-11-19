/**
 * المنحنيات التشريحية المتجهية للسيفالومتري (OrisCeph Rx3 / Dolphin Vector Contours).
 *
 * مستخلصة ومكيّفة رياضياً من قوالب المنحنيات التشريحية (`Templates/*.xml`:
 * `MANDIB`, `SINFISI`, `SPINA`, `BASE_CRA`, `NASION`, `ORBITA`, `PORION`,
 * `INCSUP`, `INCINF`, `PROF_SUP`, `PROF_INF`).
 *
 * تحوّل هذه الوحدة إحداثيات المعالم الموضوعة على صورة الأشعة إلى مسارات SVG
 * منحنية (`Cubic Bézier`) عبر تحويل التشابه الموجه (`Similarity Transform`)
 * مع مراعاة اتجاه الصورة التشريحي (`cephHandedness`). هذه المنحنيات للعرض
 * التشريحي والتراكب البصري فقط، ولا تغيّر أي معلم أو قياس رقمي مختوم.
 */

import { cephHandedness, dist, isFiniteCephPoint, type LandmarkCode, type LandmarkMap, type Pt } from "./ceph";

export interface CubicBezierSegment {
  p1: Pt;
  c1: Pt;
  c2: Pt;
  p2: Pt;
}

export interface AnatomicalContourPath {
  id: string;
  labelAr: string;
  labelEn: string;
  stroke: string;
  fill?: string;
  strokeWidthFactor: number;
  dashed?: boolean;
  /** SVG path `d` attribute in native radiograph pixel coordinates. */
  d: string;
}

interface RawTemplateTemplateSpec {
  id: string;
  labelAr: string;
  labelEn: string;
  anchor1: LandmarkCode;
  anchor2: LandmarkCode;
  base1: Pt;
  base2: Pt;
  stroke: string;
  fill?: string;
  strokeWidthFactor: number;
  segments: readonly [number, number, number, number, number, number, number, number][];
}

/**
 * قوالب منحنيات OrisCeph Rx3 الأصلية بوحدات القالب المعيارية.
 * كل سطر يمثل: [p1x, p1y, c1x, c1y, c2x, c2y, p2x, p2y].
 */
const ORIS_ANATOMICAL_TEMPLATES: readonly RawTemplateTemplateSpec[] = [
  {
    id: "mandible",
    labelAr: "الفك السفلي والرأد (Mandible)",
    labelEn: "Mandible (Me–Co)",
    anchor1: "Me",
    anchor2: "Co",
    base1: { x: 0, y: 0 },
    base2: { x: -2283, y: -4547 },
    stroke: "#059669",
    fill: "rgba(16, 185, 129, 0.05)",
    strokeWidthFactor: 1.9,
    segments: [
      [0, 0, -885, -554, -1302, -1209, -1500, -1378],
      [-1500, -1378, -1665, -1518, -1906, -1641, -2024, -1711],
      [-2024, -1711, -2220, -1827, -2537, -2286, -2531, -2628],
      [-2531, -2628, -2527, -2875, -2467, -3857, -2480, -4099],
      [-2480, -4099, -2488, -4238, -2542, -4554, -2283, -4547],
      [-2283, -4547, -2150, -4543, -2085, -4392, -2091, -4212],
      [-2091, -4212, -2098, -4026, -2066, -3864, -1929, -3747],
      [-1929, -3747, -1840, -3670, -1735, -3582, -1584, -3590],
      [-1584, -3590, -1352, -3602, -1173, -3971, -973, -3967],
      [-973, -3967, -845, -3964, -853, -3707, -898, -3588],
      [-898, -3588, -956, -3435, -1108, -3147, -1114, -2937],
      [-1114, -2937, -1119, -2762, -1096, -2429, -875, -2242],
    ],
  },
  {
    id: "symphysis",
    labelAr: "ارتفاق الذقن (Symphysis)",
    labelEn: "Mandibular Symphysis (B–Me)",
    anchor1: "B",
    anchor2: "Me",
    base1: { x: -172, y: 378 },
    base2: { x: -581, y: 1234 },
    stroke: "#0d9488",
    fill: "rgba(13, 148, 136, 0.08)",
    strokeWidthFactor: 1.7,
    segments: [
      [0, 0, -81, 121, -131, 190, -172, 378],
      [-172, 378, -208, 542, -213, 633, -232, 776],
      [-232, 776, -262, 998, -460, 1231, -581, 1234],
      [-581, 1234, -696, 1237, -843, 1129, -912, 999],
      [-912, 999, -993, 848, -1009, 766, -944, 579],
      [-944, 579, -893, 431, -791, 321, -308, -89],
    ],
  },
  {
    id: "maxilla",
    labelAr: "الفك العلوي والحنك (Maxilla)",
    labelEn: "Maxilla & Palate (PNS–ANS)",
    anchor1: "PNS",
    anchor2: "ANS",
    base1: { x: -1809, y: -960 },
    base2: { x: 551, y: -924 },
    stroke: "#0891b2",
    fill: "rgba(8, 145, 178, 0.06)",
    strokeWidthFactor: 1.8,
    segments: [
      [0, 0, -129, -36, -175, -113, -219, -205],
      [-219, -205, -254, -279, -275, -352, -369, -452],
      [-369, -452, -445, -532, -532, -612, -717, -684],
      [-717, -684, -865, -741, -1029, -768, -1240, -813],
      [-1240, -813, -1403, -847, -1468, -860, -1524, -871],
      [-1524, -871, -1566, -879, -1595, -884, -1694, -899],
      [-1694, -899, -1774, -910, -1823, -925, -1809, -960],
      [-1809, -960, -1797, -990, -1669, -983, -1453, -991],
      [-1453, -991, -1280, -997, -1125, -988, -902, -968],
      [-902, -968, -724, -952, -598, -971, -435, -1017],
      [-435, -1017, -305, -1053, -227, -1109, -136, -1132],
      [-136, -1132, -63, -1151, 31, -1080, 197, -1055],
      [197, -1055, 327, -1035, 532, -1005, 551, -924],
      [551, -924, 565, -861, 484, -864, 420, -814],
      [420, -814, 368, -774, 298, -677, 302, -559],
      [302, -559, 305, -470, 451, -268, 413, -67],
    ],
  },
  {
    id: "cranial_base",
    labelAr: "السرج التركي وقاعدة الجمجمة (Sella & Clivus)",
    labelEn: "Cranial Base (S–Ba)",
    anchor1: "S",
    anchor2: "Ba",
    base1: { x: -252, y: 245 },
    base2: { x: -1248, y: 2322 },
    stroke: "#2563eb",
    strokeWidthFactor: 1.7,
    segments: [
      [0, 0, 287, 191, 111, 384, -34, 393],
      [-34, 393, -168, 402, -240, 297, -252, 245],
      [-252, 245, -265, 190, -84, 24, -228, 24],
      [-228, 24, -317, 24, -542, 293, -590, 366],
      [-590, 366, -636, 433, -721, 566, -766, 653],
      [-766, 653, -803, 724, -808, 772, -793, 793],
      [-793, 793, -779, 808, -791, 813, -821, 808],
      [-821, 808, -845, 804, -1168, 1436, -1196, 1546],
      [-1196, 1546, -1228, 1669, -1310, 2302, -1248, 2322],
      [-1248, 2322, -1177, 2345, -911, 1734, -779, 1655],
    ],
  },
  {
    id: "upper_incisor",
    labelAr: "القاطع العلوي المركزي (U1)",
    labelEn: "Upper Central Incisor (U1A–U1)",
    anchor1: "U1A",
    anchor2: "U1",
    base1: { x: -367, y: -321 },
    base2: { x: 192, y: 457 },
    stroke: "#9333ea",
    fill: "rgba(147, 51, 234, 0.12)",
    strokeWidthFactor: 1.6,
    segments: [
      [0, 0, -8, 97, -27, 128, -63, 142],
      [-63, 142, -91, 153, -113, 164, -143, 182],
      [-143, 182, -167, 196, -179, 198, -189, 196],
      [-189, 196, -197, 194, -212, 163, -237, 102],
      [-237, 102, -257, 53, -287, -18, -335, -134],
      [-335, -134, -374, -227, -382, -247, -384, -273],
      [-384, -273, -386, -291, -389, -306, -367, -321],
      [-367, -321, -348, -334, -307, -315, -281, -287],
      [-281, -287, -260, -265, -221, -226, -155, -158],
      [-155, -158, -103, -103, -70, -69, -31, -27],
      [-31, -27, 1, 6, 27, 33, 64, 70],
      [64, 70, 93, 99, 127, 136, 149, 171],
      [149, 171, 166, 199, 172, 213, 188, 259],
      [188, 259, 201, 296, 207, 327, 211, 370],
      [211, 370, 215, 404, 208, 446, 192, 457],
      [192, 457, 176, 468, 155, 463, 136, 453],
      [136, 453, 121, 446, 108, 440, 91, 421],
      [91, 421, 69, 398, 55, 385, 40, 364],
      [40, 364, 28, 348, 9, 343, -23, 342],
    ],
  },
  {
    id: "lower_incisor",
    labelAr: "القاطع السفلي المركزي (L1)",
    labelEn: "Lower Central Incisor (L1–L1A)",
    anchor1: "L1",
    anchor2: "L1A",
    base1: { x: 162, y: -509 },
    base2: { x: -538, y: 589 },
    stroke: "#c026d3",
    fill: "rgba(192, 38, 211, 0.12)",
    strokeWidthFactor: 1.6,
    segments: [
      [0, 0, -58, -84, -92, -111, -130, -126],
      [-130, -126, -160, -137, -186, -141, -222, -142],
      [-222, -142, -251, -143, -252, -172, -240, -214],
      [-240, -214, -234, -237, -198, -278, -139, -310],
      [-139, -310, -90, -336, -60, -352, -22, -372],
      [-22, -372, 8, -388, 28, -413, 51, -456],
      [51, -456, 69, -491, 121, -534, 162, -509],
      [162, -509, 196, -487, 180, -479, 179, -455],
      [179, -455, 176, -409, 171, -401, 153, -325],
      [153, -325, 116, -169, 100, -170, 82, -127],
      [82, -127, 64, -86, 25, -28, 3, -15],
      [3, -15, -14, -6, -41, 32, -84, 104],
      [-84, 104, -118, 161, -170, 236, -257, 359],
      [-257, 359, -325, 457, -502, 622, -538, 589],
      [-538, 589, -569, 562, -577, 566, -553, 479],
      [-553, 479, -538, 424, -528, 386, -480, 294],
      [-480, 294, -442, 221, -427, 186, -389, 113],
      [-389, 113, -363, 63, -324, 1, -251, -165],
    ],
  },
];

/**
 * تحويل نقطة من فضاء القالب المعياري إلى فضاء الصورة الشعاعية
 * بناءً على نقطتي ارتكاز القالب (`base1 -> base2`) ونقطتي المعلمين (`a1 -> a2`).
 */
export function transformTemplatePoint(
  q: Pt,
  base1: Pt,
  base2: Pt,
  a1: Pt,
  a2: Pt,
  handedness: 1 | -1 = 1,
): Pt {
  const dbx = base2.x - base1.x;
  const dby = base2.y - base1.y;
  const lb = Math.hypot(dbx, dby);
  if (!Number.isFinite(lb) || lb === 0) return { x: NaN, y: NaN };

  const ubx = dbx / lb;
  const uby = dby / lb;
  const nbx = -uby;
  const nby = ubx;

  const relX = q.x - base1.x;
  const relY = q.y - base1.y;
  const alpha = (relX * ubx + relY * uby) / lb;
  const beta = (relX * nbx + relY * nby) / lb;

  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const nax = -day * handedness;
  const nay = dax * handedness;

  return {
    x: a1.x + alpha * dax + beta * nax,
    y: a1.y + alpha * day + beta * nay,
  };
}

function fmt(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

function segmentsToSvgPath(
  segments: readonly [number, number, number, number, number, number, number, number][],
  base1: Pt,
  base2: Pt,
  a1: Pt,
  a2: Pt,
  handedness: 1 | -1,
): string | null {
  if (!isFiniteCephPoint(a1) || !isFiniteCephPoint(a2) || dist(a1, a2) < 2) return null;
  const parts: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const [p1x, p1y, c1x, c1y, c2x, c2y, p2x, p2y] = segments[i];
    const p1 = transformTemplatePoint({ x: p1x, y: p1y }, base1, base2, a1, a2, handedness);
    const c1 = transformTemplatePoint({ x: c1x, y: c1y }, base1, base2, a1, a2, handedness);
    const c2 = transformTemplatePoint({ x: c2x, y: c2y }, base1, base2, a1, a2, handedness);
    const p2 = transformTemplatePoint({ x: p2x, y: p2y }, base1, base2, a1, a2, handedness);
    if (!isFiniteCephPoint(p1) || !isFiniteCephPoint(c1) || !isFiniteCephPoint(c2) || !isFiniteCephPoint(p2)) {
      return null;
    }
    if (i === 0) {
      parts.push(`M ${fmt(p1.x)} ${fmt(p1.y)}`);
    }
    parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(p2.x)} ${fmt(p2.y)}`);
  }
  return parts.join(" ");
}

/**
 * بناء منحنى البروفايل الوجهي للأنسجة الرخوة (Catmull-Rom إلى Cubic Bézier)
 * عبر المعالم الرخوة الموضوعة بالترتيب التشريحي.
 */
export function buildSoftTissueProfileSvgPath(points: LandmarkMap): string | null {
  const orderedCodes: LandmarkCode[] = ["N", "Prn", "Sn", "Ls", "Li", "PogS", "Me"];
  const pts: Pt[] = [];
  for (const code of orderedCodes) {
    const pt = points[code];
    if (isFiniteCephPoint(pt)) pts.push(pt);
  }
  if (pts.length < 3) return null;

  const parts: string[] = [`M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const tension = 0.22;
    const c1 = {
      x: p1.x + (p2.x - p0.x) * tension,
      y: p1.y + (p2.y - p0.y) * tension,
    };
    const c2 = {
      x: p2.x - (p3.x - p1.x) * tension,
      y: p2.y - (p3.y - p1.y) * tension,
    };
    parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)}, ${fmt(c2.x)} ${fmt(c2.y)}, ${fmt(p2.x)} ${fmt(p2.y)}`);
  }
  return parts.join(" ");
}

/**
 * بناء جميع المنحنيات التشريحية المتاحة من خريطة المعالم الحالية.
 */
export function buildAnatomicalContours(points: LandmarkMap): AnatomicalContourPath[] {
  const handedness = cephHandedness(points) ?? 1;
  const paths: AnatomicalContourPath[] = [];

  for (const tpl of ORIS_ANATOMICAL_TEMPLATES) {
    const a1 = points[tpl.anchor1];
    const a2 = points[tpl.anchor2];
    if (!isFiniteCephPoint(a1) || !isFiniteCephPoint(a2)) continue;
    const d = segmentsToSvgPath(tpl.segments, tpl.base1, tpl.base2, a1, a2, handedness);
    if (!d) continue;
    paths.push({
      id: tpl.id,
      labelAr: tpl.labelAr,
      labelEn: tpl.labelEn,
      stroke: tpl.stroke,
      fill: tpl.fill,
      strokeWidthFactor: tpl.strokeWidthFactor,
      d,
    });
  }

  // Fallback mandible contour using Go–Me + Ar/Co when Co is not yet placed but Ar + Go + Me exist
  if (!points.Co && isFiniteCephPoint(points.Me) && isFiniteCephPoint(points.Ar)) {
    const tpl = ORIS_ANATOMICAL_TEMPLATES[0];
    const d = segmentsToSvgPath(tpl.segments, tpl.base1, tpl.base2, points.Me, points.Ar, handedness);
    if (d) {
      paths.push({
        id: "mandible_ar",
        labelAr: "الفك السفلي والرأد (Me–Ar)",
        labelEn: "Mandible (Me–Ar)",
        stroke: tpl.stroke,
        fill: tpl.fill,
        strokeWidthFactor: tpl.strokeWidthFactor,
        d,
      });
    }
  }

  // Orbital rim & nasal bridge curve when Or and N are placed
  if (isFiniteCephPoint(points.N) && isFiniteCephPoint(points.Or) && dist(points.N, points.Or) >= 2) {
    const orbitTpl: readonly [number, number, number, number, number, number, number, number][] = [
      [0, 0, -729, 209, -1117, 1330, -496, 1461],
      [-496, 1461, -444, 1472, -421, 1461, -337, 1427],
    ];
    const d = segmentsToSvgPath(orbitTpl, { x: 0, y: 0 }, { x: -496, y: 1461 }, points.N, points.Or, handedness);
    if (d) {
      paths.push({
        id: "orbit",
        labelAr: "الحافة الحجاجية (Orbit)",
        labelEn: "Orbital Rim (N–Or)",
        stroke: "#d97706",
        strokeWidthFactor: 1.5,
        d,
      });
    }
  }

  const softProfile = buildSoftTissueProfileSvgPath(points);
  if (softProfile) {
    paths.push({
      id: "soft_profile",
      labelAr: "منحنى البروفايل الوجهي الرخو (Soft Tissue Profile)",
      labelEn: "Soft-Tissue Profile Curve",
      stroke: "#e11d48",
      strokeWidthFactor: 2.1,
      d: softProfile,
    });
  }

  return paths;
}
