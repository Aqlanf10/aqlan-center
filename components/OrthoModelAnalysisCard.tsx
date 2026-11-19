"use client";

import { useMemo, useState } from "react";
import {
  computeBoltonAnalysis,
  computeLittleIrregularity,
  computePontIndex,
  LITTLE_CONTACT_KEYS,
  LOWER_MESIODISTAL_TEETH,
  PENTA_ARCH_FORMS,
  UPPER_MESIODISTAL_TEETH,
  type LittleContactKey,
  type PentaArchFormId,
  type ToothWidthsMap,
} from "@/lib/ortho-model-indices";

const DEFAULT_ADULT_TOOTH_WIDTHS: Record<number, string> = {
  16: "10.4", 15: "6.8", 14: "7.0", 13: "7.8", 12: "6.6", 11: "8.6",
  21: "8.6", 22: "6.6", 23: "7.8", 24: "7.0", 25: "6.8", 26: "10.4",
  36: "11.0", 35: "7.1", 34: "7.0", 33: "6.8", 32: "5.9", 31: "5.4",
  41: "5.4", 42: "5.9", 43: "6.8", 44: "7.0", 45: "7.1", 46: "11.0",
};

export function OrthoModelAnalysisCard() {
  const [toothInputs, setToothInputs] = useState<Record<number, string>>({});
  const [premolarWidth, setPremolarWidth] = useState("");
  const [molarWidth, setMolarWidth] = useState("");
  const [littleInputs, setLittleInputs] = useState<Partial<Record<LittleContactKey, string>>>({});
  const [selectedArchForm, setSelectedArchForm] = useState<PentaArchFormId>("normal");

  const parsedWidths = useMemo<ToothWidthsMap>(() => {
    const out: ToothWidthsMap = {};
    for (const [key, raw] of Object.entries(toothInputs)) {
      const n = Number(raw);
      if (raw.trim() !== "" && Number.isFinite(n) && n > 0) out[Number(key)] = n;
    }
    return out;
  }, [toothInputs]);

  const parsedLittle = useMemo(() => {
    const out: Partial<Record<LittleContactKey, number>> = {};
    for (const key of LITTLE_CONTACT_KEYS) {
      const raw = littleInputs[key] ?? "";
      const n = Number(raw);
      if (raw.trim() !== "" && Number.isFinite(n) && n >= 0) out[key] = n;
    }
    return out;
  }, [littleInputs]);

  const bolton = useMemo(() => computeBoltonAnalysis(parsedWidths), [parsedWidths]);
  const pont = useMemo(
    () => computePontIndex(
      parsedWidths,
      premolarWidth.trim() ? Number(premolarWidth) : null,
      molarWidth.trim() ? Number(molarWidth) : null,
    ),
    [parsedWidths, premolarWidth, molarWidth],
  );
  const little = useMemo(() => computeLittleIrregularity(parsedLittle), [parsedLittle]);
  const archForm = PENTA_ARCH_FORMS.find((item) => item.id === selectedArchForm) ?? PENTA_ARCH_FORMS[0];

  return (
    <details
      data-testid="ortho-model-indices-panel"
      className="rounded-xl border border-slate-200 bg-white px-2 py-0 sm:p-3 text-xs"
    >
      <summary className="flex min-h-11 cursor-pointer items-center justify-between font-black text-navy-900">
        <span>🦷 حاسبة نماذج الأسنان وأشكال الأقواس (OrisCeph ModelliAdv: Bolton · Pont · Little · PentaArch)</span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
          حساب مساعد · لا يولّد أوامر حفظ تلقائية
        </span>
      </summary>

      <div className="space-y-4 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-slate-600">
            أدخل العروض الأنسية الوحشية للأسنان بالمليمتر (<span dir="ltr">mm</span>) لحساب مؤشر بولتون الكلي (<span dir="ltr">6–6</span>) والأمامي (<span dir="ltr">3–3</span>) ومؤشر بونت لعرض القوس السني وفق معادلات <span dir="ltr">OrisCeph ModelliAdv</span>.
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setToothInputs({ ...DEFAULT_ADULT_TOOTH_WIDTHS })}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-navy-900 hover:bg-slate-100"
            >
              تعبئة قيم معيارية تجريبية (Bolton Ideal)
            </button>
            <button
              type="button"
              onClick={() => { setToothInputs({}); setPremolarWidth(""); setMolarWidth(""); setLittleInputs({}); }}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50"
            >
              تفريغ الحقول
            </button>
          </div>
        </div>

        {/* جدول إدخال العروض الأنسية الوحشية للأسنان العلوية والسفلية */}
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-2.5">
          <div>
            <p className="mb-1 font-bold text-navy-900">القوس العلوي (16 إلى 26 — بالمليمتر):</p>
            <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12" dir="ltr">
              {UPPER_MESIODISTAL_TEETH.map((tooth) => (
                <label key={tooth} className="block text-center">
                  <span className="block font-mono text-[10px] font-bold text-slate-600">#{tooth}</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`عرض السن ${tooth}`}
                    value={toothInputs[tooth] ?? ""}
                    onChange={(e) => setToothInputs((prev) => ({ ...prev, [tooth]: e.target.value }))}
                    placeholder="mm"
                    className="w-full rounded border border-slate-300 bg-white px-1 py-1 text-center font-mono text-[11px]"
                  />
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1 font-bold text-navy-900">القوس السفلي (36 إلى 46 — بالمليمتر):</p>
            <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12" dir="ltr">
              {LOWER_MESIODISTAL_TEETH.map((tooth) => (
                <label key={tooth} className="block text-center">
                  <span className="block font-mono text-[10px] font-bold text-slate-600">#{tooth}</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`عرض السن ${tooth}`}
                    value={toothInputs[tooth] ?? ""}
                    onChange={(e) => setToothInputs((prev) => ({ ...prev, [tooth]: e.target.value }))}
                    placeholder="mm"
                    className="w-full rounded border border-slate-300 bg-white px-1 py-1 text-center font-mono text-[11px]"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* نتائج مؤشر بولتون (Bolton 6-6 & 3-3) ومؤشر بونت (Pont's Index) */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-3">
            <h5 className="mb-2 font-black text-navy-900">1) تحليل بولتون لتناسب حجوم الأسنان (Bolton Index)</h5>
            <dl className="space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <dt className="text-slate-600">مجموع الأسنان الـ 12 (علوي / سفلي):</dt>
                <dd className="font-mono font-bold" dir="ltr">
                  {bolton.sumUpper12Mm ?? "—"} mm / {bolton.sumLower12Mm ?? "—"} mm
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">النسبة الكلية 6–6 (المعيار 91.3%±1.91):</dt>
                <dd className="font-mono font-bold text-navy-900" dir="ltr">
                  {bolton.overallRatioPercent !== null ? `${bolton.overallRatioPercent}%` : "أكمل الأسنان الـ 24"}
                </dd>
              </div>
              {bolton.overallExcessArch && (
                <p className="rounded-lg bg-navy-50 px-2 py-1 font-bold text-navy-900">
                  {bolton.overallExcessArch === "balanced"
                    ? "✓ تناسب كلي متوازن بين القوسين (6–6)"
                    : bolton.overallExcessArch === "lower"
                      ? `زيادة سنية كلية في القوس السفلي بمقدار ${bolton.overallExcessMm} مم`
                      : `زيادة سنية كلية في القوس العلوي بمقدار ${bolton.overallExcessMm} مم`}
                </p>
              )}
              <div className="flex justify-between border-t border-slate-100 pt-1.5">
                <dt className="text-slate-600">مجموع الأماميات الـ 6 (علوي / سفلي):</dt>
                <dd className="font-mono font-bold" dir="ltr">
                  {bolton.sumUpper6Mm ?? "—"} mm / {bolton.sumLower6Mm ?? "—"} mm
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">النسبة الأمامية 3–3 (المعيار 77.2%±1.65):</dt>
                <dd className="font-mono font-bold text-navy-900" dir="ltr">
                  {bolton.anteriorRatioPercent !== null ? `${bolton.anteriorRatioPercent}%` : "أكمل الأماميات الـ 12 (13..23 و 33..43)"}
                </dd>
              </div>
              {bolton.anteriorExcessArch && (
                <p className="rounded-lg bg-emerald-50 px-2 py-1 font-bold text-emerald-900">
                  {bolton.anteriorExcessArch === "balanced"
                    ? "✓ تناسب أمامي متوازن بين القوسين (3–3)"
                    : bolton.anteriorExcessArch === "lower"
                      ? `زيادة سنية أمامية في القوس السفلي بمقدار ${bolton.anteriorExcessMm} مم`
                      : `زيادة سنية أمامية في القوس العلوي بمقدار ${bolton.anteriorExcessMm} مم`}
                </p>
              )}
            </dl>
          </div>

          <div className="rounded-xl border border-slate-200 p-3">
            <h5 className="mb-2 font-black text-navy-900">2) مؤشر بونت لعرض القوس (Pont&apos;s Arch Width Index)</h5>
            <dl className="space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <dt className="text-slate-600">مجموع القواطع العلوية الأربعة (SI = 12..22):</dt>
                <dd className="font-mono font-bold" dir="ltr">{pont.sumUpperIncisorsMm !== null ? `${pont.sumUpperIncisorsMm} mm` : "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">العرض المثالي عند الضواحك الأولى (SI×100/80):</dt>
                <dd className="font-mono font-bold text-navy-900" dir="ltr">{pont.idealPremolarWidthMm !== null ? `${pont.idealPremolarWidthMm} mm` : "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-600">العرض المثالي عند الأرحاء الأولى (SI×100/64):</dt>
                <dd className="font-mono font-bold text-navy-900" dir="ltr">{pont.idealMolarWidthMm !== null ? `${pont.idealMolarWidthMm} mm` : "—"}</dd>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="block">
                  <span className="block text-[10px] font-bold text-slate-600">العرض المقاس (14–24 مم)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={premolarWidth}
                    onChange={(e) => setPremolarWidth(e.target.value)}
                    placeholder="مثال: 36.5"
                    dir="ltr"
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono"
                  />
                </label>
                <label className="block">
                  <span className="block text-[10px] font-bold text-slate-600">العرض المقاس (16–26 مم)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={molarWidth}
                    onChange={(e) => setMolarWidth(e.target.value)}
                    placeholder="مثال: 47.0"
                    dir="ltr"
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono"
                  />
                </label>
              </div>
              {(pont.premolarDiscrepancyMm !== null || pont.molarDiscrepancyMm !== null) && (
                <p className="rounded-lg bg-slate-100 px-2 py-1 font-bold text-slate-800">
                  فرق العرض المقاس عن المثالي: الضواحك{" "}
                  <span dir="ltr">{pont.premolarDiscrepancyMm !== null ? `${pont.premolarDiscrepancyMm > 0 ? "+" : ""}${pont.premolarDiscrepancyMm} mm` : "—"}</span>
                  {" · "}الأرحاء{" "}
                  <span dir="ltr">{pont.molarDiscrepancyMm !== null ? `${pont.molarDiscrepancyMm > 0 ? "+" : ""}${pont.molarDiscrepancyMm} mm` : "—"}</span>
                </p>
              )}
            </dl>
          </div>
        </div>

        {/* مؤشر ليتل لعدم الانتظام + قوالب PentaArch الخمسة */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-3">
            <h5 className="mb-2 font-black text-navy-900">3) مؤشر ليتل لعدم الانتظام الأمامي السفلي (Little&apos;s Index)</h5>
            <div className="grid grid-cols-5 gap-1.5" dir="ltr">
              {LITTLE_CONTACT_KEYS.map((contact) => (
                <label key={contact} className="block text-center">
                  <span className="block font-mono text-[10px] font-bold text-slate-600">{contact}</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={`انزياح نقطة التماس ${contact}`}
                    value={littleInputs[contact] ?? ""}
                    onChange={(e) => setLittleInputs((prev) => ({ ...prev, [contact]: e.target.value }))}
                    placeholder="mm"
                    className="w-full rounded border border-slate-300 px-1 py-1 text-center font-mono text-[11px]"
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-navy-900">
              المجموع: <span className="font-mono" dir="ltr">{little.totalMm !== null ? `${little.totalMm} mm` : "—"}</span>
              {" · "}{little.labelAr}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h5 className="font-black text-navy-900">4) قوالب شكل القوس الخمسة (OrisCeph PentaArch)</h5>
              <select
                aria-label="قالب شكل القوس PentaArch"
                value={selectedArchForm}
                onChange={(e) => setSelectedArchForm(e.target.value as PentaArchFormId)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-navy-900"
              >
                {PENTA_ARCH_FORMS.map((form) => (
                  <option key={form.id} value={form.id}>{form.labelAr}</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-3">
              <svg viewBox="0 0 200 180" className="h-28 w-32 shrink-0 rounded-lg border border-slate-200 bg-slate-50" role="img" aria-label={archForm.labelAr}>
                {PENTA_ARCH_FORMS.map((form) => (
                  <path
                    key={form.id}
                    d={form.svgPath}
                    fill="none"
                    stroke={form.id === archForm.id ? "#1e3a8a" : "#cbd5e1"}
                    strokeWidth={form.id === archForm.id ? 3 : 1.2}
                    strokeDasharray={form.id === archForm.id ? undefined : "3 3"}
                  />
                ))}
              </svg>
              <div className="space-y-1 text-[11px] text-slate-600">
                <p className="font-bold text-navy-900">{archForm.labelAr}</p>
                <p dir="ltr" className="font-mono text-[10px] text-slate-500">
                  Curvature: {archForm.anteriorCurvatureRatio}x · Canine: {archForm.canineWidthFactor}x · Molar: {archForm.molarWidthFactor}x
                </p>
                <p>يقارن المنحنى الكحلي شكل القوس المختار ببقية أشكال <span dir="ltr">PentaArch</span> الأربعة لاختيار سلك القوس الأنسب.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </details>
  );
}
