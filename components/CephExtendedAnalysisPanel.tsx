"use client";

import { useMemo, useState } from "react";
import type { EnrichedMeasurement, LandmarkMap } from "@/lib/ceph";
import {
  buildCephWigglegram,
  computeExtendedCephIndices,
  computeSnFhCorrections,
  REGIONAL_NORM_SETS,
  type RegionalNormSetId,
} from "@/lib/ceph-extended-analyses";

const CATEGORY_LABEL: Record<string, string> = {
  skeletal_ap: "الهيكلي السهمي (AP Skeletal)",
  skeletal_vertical: "الهيكلي العمودي (Vertical Skeletal)",
  dental: "الأسنان والقواطع (Dento-Alveolar)",
  soft_tissue: "الأنسجة الرخوة والتجميل (Soft Tissue)",
};

export function CephExtendedAnalysisPanel({
  points,
  scale,
  measurements,
}: {
  points: LandmarkMap;
  scale: number | null;
  measurements: readonly EnrichedMeasurement[];
}) {
  const [normSetId, setNormSetId] = useState<RegionalNormSetId>("cairo_adult_2013");
  const normSet = REGIONAL_NORM_SETS[normSetId];

  const measuredMap = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const row of measurements) {
      map.set(row.code, row.value);
    }
    return map;
  }, [measurements]);

  const snFhReport = useMemo(() => computeSnFhCorrections(points), [points]);
  const extendedIndices = useMemo(() => computeExtendedCephIndices(points, scale), [points, scale]);
  const wigglegram = useMemo(() => buildCephWigglegram(measuredMap, normSet), [measuredMap, normSet]);

  const activePoints = wigglegram
    .map((row, idx) => (row.clampedZ !== null ? { idx, z: row.clampedZ, row } : null))
    .filter((item): item is { idx: number; z: number; row: (typeof wigglegram)[number] } => item !== null);

  const rowHeight = 28;
  const chartTop = 32;
  const svgHeight = chartTop + wigglegram.length * rowHeight + 16;
  const centerX = 210;
  const pxPerSd = 44;
  const xForZ = (z: number) => centerX + z * pxPerSd;
  const yForRow = (index: number) => chartTop + index * rowHeight + rowHeight / 2;

  const polylinePoints = activePoints.map((item) => `${xForZ(item.z)},${yForRow(item.idx)}`).join(" ");

  return (
    <details
      data-testid="ceph-extended-analysis-panel"
      className="rounded-2xl border border-navy-200 bg-white p-3.5 text-xs shadow-2xs"
    >
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2 font-black text-navy-900">
        <span>📐 تحليلات OrisCeph / Dolphin المتقدمة ومعايير الجامعات العربية (Cairo Norms &amp; Wigglegram)</span>
        <span className="rounded-full bg-navy-50 px-2.5 py-0.5 text-[10px] font-bold text-navy-800">
          مرجع إضافي · لا يغيّر القياسات المختومة
        </span>
      </summary>

      <div className="mt-3 space-y-4 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-2.5">
          <div>
            <p className="font-extrabold text-navy-900">{normSet.nameAr}</p>
            <p className="text-[11px] text-slate-500" dir="ltr">{normSet.citation}</p>
          </div>
          <label className="flex items-center gap-2 font-bold text-slate-700">
            <span>المجموعة المرجعية:</span>
            <select
              aria-label="المعيار الإقليمي للسيفالومتري"
              value={normSetId}
              onChange={(event) => setNormSetId(event.target.value as RegionalNormSetId)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900"
            >
              <option value="cairo_adult_2013">جامعة القاهرة — البالغون العرب (2013)</option>
              <option value="cairo_mixed_2013">جامعة القاهرة — الإطباق المختلط واليافعون (2013)</option>
            </select>
          </label>
        </div>

        {/* 1. تصحيح ميل قاعدة الجمجمة SN/FH (Eastman / Cairo University Correction) */}
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-black text-navy-900">
              1) تصحيح ميل قاعدة الجمجمة الأمامية (SN/FH Orientation Correction — المرجع 7°)
            </h4>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              snFhReport.snFhAngle === null
                ? "bg-slate-100 text-slate-600"
                : snFhReport.correctionNeeded
                  ? "bg-amber-100 text-amber-900"
                  : "bg-emerald-100 text-emerald-900"
            }`}>
              {snFhReport.snFhAngle === null
                ? "زاوية SN/FH غير متاحة بعد"
                : `SN/FH = ${snFhReport.snFhAngle}° (الفرق عن 7°: ${snFhReport.deviationFromSeven! > 0 ? `+${snFhReport.deviationFromSeven}` : snFhReport.deviationFromSeven}°)`}
            </span>
          </div>
          <p className="mb-2 text-[11px] text-slate-600">
            عند اختلاف زاوية <span dir="ltr">SN/FH</span> عن <span dir="ltr">7°</span>، تتأثر زوايا <span dir="ltr">SNA / SNB / SND / PP-SN / MP-SN</span> بميل قاعدة الجمجمة هندسياً؛ يعرض الجدول القيم الخام والقيم المصححة وفق ورقة تشخيص جامعة القاهرة.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="p-1.5 text-right">القياس</th>
                  <th className="p-1.5 text-left">القيمة الخام</th>
                  <th className="p-1.5 text-left">القيمة المصححة</th>
                  <th className="p-1.5 text-left">معيار القاهرة</th>
                  <th className="p-1.5 text-left">معادلة التصحيح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {snFhReport.rows.map((row) => (
                  <tr key={row.code}>
                    <td className="p-1.5 font-bold text-navy-900">{row.labelAr}</td>
                    <td className="p-1.5 text-left font-mono">{row.raw !== null ? `${row.raw}°` : "—"}</td>
                    <td className="p-1.5 text-left font-mono font-bold text-navy-900">{row.corrected !== null ? `${row.corrected}°` : "—"}</td>
                    <td className="p-1.5 text-left font-mono text-slate-600">{row.cairoMean}°±{row.cairoSd}°</td>
                    <td className="p-1.5 text-left font-mono text-[11px] text-slate-500" dir="ltr">{row.formulaNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 2. مخطط الانحراف المعياري المتعرج (Dolphin / OrisCeph Wigglegram Polygon) */}
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-black text-navy-900">
              2) مخطط الانحراف المعياري المتعرج (Dolphin / OrisCeph Normative Wigglegram)
            </h4>
            <span className="text-[11px] text-slate-500">
              النطاق الأخضر: ±1 SD · النطاق الأصفر: ±2 SD · خط المريض المتصل بالانحراف المعياري (Z-Score)
            </span>
          </div>
          <div className="overflow-x-auto">
            <div className="grid min-w-[660px] grid-cols-[1.2fr_420px_1fr] items-start gap-2">
              <div className="space-y-0 divide-y divide-slate-100 pt-8">
                {wigglegram.map((row) => (
                  <div key={row.code} className="flex h-7 items-center justify-between px-1 text-[11px]">
                    <span className="truncate font-bold text-navy-900" title={ `${CATEGORY_LABEL[row.category]} — ${row.labelAr}` }>
                      {row.labelAr}
                    </span>
                    <span className="font-mono text-slate-600" dir="ltr">
                      {row.value !== null ? `${row.value}${row.unit}` : "—"} ({row.mean}±{row.sd})
                    </span>
                  </div>
                ))}
              </div>

              <svg
                viewBox={`0 0 420 ${svgHeight}`}
                className="w-[420px] select-none rounded-lg border border-slate-200 bg-slate-50"
                role="img"
                aria-label="مخطط الانحراف المعياري السيفالومتري"
              >
                {/* نطاق ±2 SD */}
                <rect x={xForZ(-2)} y={chartTop} width={pxPerSd * 4} height={wigglegram.length * rowHeight} fill="rgba(251, 191, 36, 0.14)" />
                {/* نطاق ±1 SD */}
                <rect x={xForZ(-1)} y={chartTop} width={pxPerSd * 2} height={wigglegram.length * rowHeight} fill="rgba(16, 185, 129, 0.16)" />

                {/* خطوط الشبكة العمودية للانحراف المعياري */}
                {[-3, -2, -1, 0, 1, 2, 3].map((sd) => (
                  <g key={sd}>
                    <line
                      x1={xForZ(sd)}
                      y1={chartTop - 6}
                      x2={xForZ(sd)}
                      y2={svgHeight - 10}
                      stroke={sd === 0 ? "#0f172a" : "#cbd5e1"}
                      strokeWidth={sd === 0 ? 1.6 : 1}
                      strokeDasharray={sd === 0 ? undefined : "3 3"}
                    />
                    <text x={xForZ(sd)} y={20} textAnchor="middle" fontSize="10" fontWeight="bold" fill={sd === 0 ? "#0f172a" : "#64748b"}>
                      {sd === 0 ? "المتوسط 0" : sd > 0 ? `+${sd}SD` : `${sd}SD`}
                    </text>
                  </g>
                ))}

                {/* خطوط الصفوف الأفقية */}
                {wigglegram.map((row, idx) => (
                  <line
                    key={`grid-${row.code}`}
                    x1={12}
                    y1={yForRow(idx)}
                    x2={408}
                    y2={yForRow(idx)}
                    stroke="#e2e8f0"
                    strokeWidth={0.8}
                  />
                ))}

                {/* المضلع المتصل للمريض (Wigglegram Polyline) */}
                {activePoints.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#1e3a8a"
                    strokeWidth={2.2}
                    points={polylinePoints}
                  />
                )}

                {/* نقاط القياسات */}
                {activePoints.map(({ idx, z, row }) => {
                  const color = Math.abs(z) <= 1 ? "#059669" : Math.abs(z) <= 2 ? "#d97706" : "#dc2626";
                  return (
                    <circle
                      key={`pt-${row.code}`}
                      cx={xForZ(z)}
                      cy={yForRow(idx)}
                      r={4.5}
                      fill={color}
                      stroke="#ffffff"
                      strokeWidth={1.5}
                    />
                  );
                })}
              </svg>

              <div className="space-y-0 divide-y divide-slate-100 pt-8">
                {wigglegram.map((row) => (
                  <div key={`interp-${row.code}`} className="flex h-7 items-center px-1.5 text-[11px]">
                    <span className={`truncate font-semibold ${
                      row.status === "normal"
                        ? "text-emerald-800"
                        : row.status === "missing"
                          ? "text-slate-400"
                          : "text-amber-900"
                    }`}>
                      {row.interpretationAr}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 3. مؤشرات التجميل الوجهي ومثلث Powell (OrisCeph EST_LAT1 & Cairo Soft Tissue) */}
        <div className="rounded-xl border border-slate-200 p-3">
          <h4 className="mb-2 font-black text-navy-900">
            3) مؤشرات الأنسجة الرخوة ومثلث Powell الجمالي (OrisCeph EST_LAT1 / Dolphin Facial)
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="p-1.5 text-right">المؤشر</th>
                  <th className="p-1.5 text-left">القيمة</th>
                  <th className="p-1.5 text-left">المرجع</th>
                  <th className="p-1.5 text-right">القراءة الوصفية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {extendedIndices.map((idx) => (
                  <tr key={idx.code}>
                    <td className="p-1.5">
                      <span className="font-bold text-navy-900">{idx.labelAr}</span>
                      <span className="block text-[10px] text-slate-500" dir="ltr">{idx.labelEn} · {idx.source}</span>
                    </td>
                    <td className="p-1.5 text-left font-mono font-bold text-navy-900">
                      {idx.value !== null ? `${idx.value}${idx.unit}` : "—"}
                    </td>
                    <td className="p-1.5 text-left font-mono text-slate-600" dir="ltr">
                      {idx.mean}±{idx.sd}{idx.unit}
                    </td>
                    <td className="p-1.5 text-slate-700">{idx.interpretationAr}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </details>
  );
}
