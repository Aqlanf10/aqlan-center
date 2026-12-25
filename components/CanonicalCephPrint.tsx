import type { SettingsMap } from "@/lib/settings";
import type { CanonicalCephStudy } from "@/lib/canonical-ceph-projection";
import { CEPH_READ_PHASES } from "@/lib/canonical-ceph-projection";
import type { CanonicalCephComparison, CephPairStudy } from "@/lib/canonical-ceph-pair-projection";
import { PrintHeader, PrintFooter } from "@/components/PrintHeader";
import { PrintButton } from "@/components/PrintButton";
import { PrintMetadata, PrintTableFrame } from "@/components/PrintDocument";
import { formatClinicDate } from "@/lib/clinic-clock";

type Identity = { fullName: string; patientNumber: string };
type PrintContext = { patient: Identity; settings: SettingsMap };

const stateText = (status: "draft" | "completed") => status === "completed" ? "معتمدة حسب السجل" : "مسودة غير معتمدة";
const unavailable = "غير مسجل";
const normNotice = "وحدات القياس والمعايير المرجعية التاريخية غير محفوظة مع القيم؛ لا إعادة حساب ولا استبدال بالمرجع الحالي.";

function PatientIdentity({ patient }: { patient: Identity }) {
  return <>
    <div>المريض / Patient: <b>{patient.fullName}</b></div>
    <div>رقم الملف / File #: <bdi>{patient.patientNumber}</bdi></div>
  </>;
}

function SavedLandmarkDrawing({ landmarks }: { landmarks: CanonicalCephStudy["landmarks"] }) {
  if (!landmarks.length) return null;
  const xs = landmarks.map(p => p.x), ys = landmarks.map(p => p.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const width = Math.max(1, Math.max(...xs) - minX), height = Math.max(1, Math.max(...ys) - minY);
  const pad = Math.max(width, height) * 0.12 + 1;
  const fontSize = Math.max(width, height) / 38 + 1;
  return <section className="print-watermark-protected">
    <h3>مخطط المعالم المسجلة · Saved landmark geometry</h3>
    <p>رسم من الإحداثيات المحفوظة بالبكسل، دون أصل الأشعة. ليس بمقياس طباعة فعلي ولا يعيد حساب القياسات.</p>
    <svg role="img" aria-label="مخطط المعالم المحفوظة" viewBox={`${minX-pad} ${minY-pad} ${width+2*pad} ${height+2*pad}`} style={{ width: "100%", height: "55mm", background: "#fafbfc" }}>
      {landmarks.map((p,i) => <g key={`${p.code}:${i}`}>
        <circle cx={p.x} cy={p.y} r={fontSize * .2} fill={p.source === "manual" ? "#0f172a" : "#b45309"} />
        <text x={p.x + fontSize * .3} y={p.y - fontSize * .3} fontSize={fontSize} fill="#0f172a">{p.code}</text>
      </g>)}
    </svg>
  </section>;
}

/** Governed rendering uses only the admitted saved projection; the legacy
 * tracing/interpretation engine is deliberately not invoked. */
export function CanonicalCephStudyPrint({ study, patient, settings }: PrintContext & { study: CanonicalCephStudy }) {
  const a = study.analysis;
  return <><PrintButton /><div className="sheet sheet-a4" style={{ fontSize: "9pt", lineHeight: 1.45 }}>
    <PrintHeader settings={settings} title="تقرير السجل السيفالومتري المحفوظ · Saved Cephalometric Report" />
    <PrintMetadata>
      <PatientIdentity patient={patient} />
      <div>رقم الدراسة: <bdi>#{a.id}</bdi></div>
      <div>المرحلة: {CEPH_READ_PHASES[a.phase] ?? a.phase}</div>
      <div>الحالة: <b>{stateText(a.status)}</b></div>
      <div>تاريخ التصوير: {a.xrayDate ?? unavailable}</div>
      <div>الجهاز: {a.device ?? unavailable}</div>
      <div>المرجع المسجل: <bdi>{a.refSet || unavailable}</bdi></div>
      <div>المعايرة المسجلة: {a.mmPerPixel === null ? unavailable : <bdi>{a.mmPerPixel} mm/px</bdi>}</div>
      <div>مرجع الصورة: {a.imageState === "available" ? "متاح حسب السجل" : "غير متاح"}</div>
      {a.calibration !== null && <div>نقطتا المعايرة المسجلتان: <bdi>({a.calibration.x1}, {a.calibration.y1}) → ({a.calibration.x2}, {a.calibration.y2}) = {a.calibration.mm} mm</bdi></div>}
    </PrintMetadata>
    {a.status === "draft" && <p style={{ color: "#92400e", fontWeight: 800 }} data-testid="canonical-ceph-print-draft">مسودة غير معتمدة؛ ليست تقرير نتائج معتمدًا.</p>}
    <p>{normNotice}</p>
    <SavedLandmarkDrawing landmarks={study.landmarks} />
    <h3>القياسات المحفوظة · Saved measurements</h3>
    {study.measurements.length ? <PrintTableFrame><table className="items" data-testid="canonical-ceph-print-measurements">
      <thead><tr><th>الرمز / Code</th><th>القيمة المحفوظة / Value</th></tr></thead>
      <tbody>{study.measurements.map((m,i) => <tr key={`${m.code}:${i}`}><td><bdi>{m.code}</bdi></td><td><bdi>{m.value}</bdi></td></tr>)}</tbody>
    </table></PrintTableFrame> : <p>لا توجد قياسات محفوظة؛ لم تُحسب نتائج بديلة.</p>}
    <h3>المعالم المسجلة</h3>
    {study.landmarks.length ? <PrintTableFrame><table className="items"><thead><tr><th>الرمز</th><th>X / Y (px)</th><th>المصدر</th><th>المؤكد المسجل</th></tr></thead>
      <tbody>{study.landmarks.map((p,i) => <tr key={`${p.code}:${i}`}><td><bdi>{p.code}</bdi></td><td><bdi>{p.x} / {p.y}</bdi></td><td>{p.source === "manual" ? "يدوي" : "مقترح"}</td><td>{p.confirmedBy || unavailable}</td></tr>)}</tbody>
    </table></PrintTableFrame> : <p>لا توجد معالم محفوظة.</p>}
    <h3>ملاحظة الدراسة</h3><p style={{ whiteSpace:"pre-wrap" }}>{a.note ?? unavailable}</p>
    <h3>التشخيص المسجل {a.status === "draft" ? "(مسودة)" : ""}</h3>
    {study.diagnosis ? <dl style={{ whiteSpace:"pre-wrap" }}>
      <dt>هيكلي</dt><dd>{study.diagnosis.skeletal ?? unavailable}</dd>
      <dt>سني</dt><dd>{study.diagnosis.dental ?? unavailable}</dd>
      <dt>الأنسجة الرخوة</dt><dd>{study.diagnosis.softTissue ?? unavailable}</dd>
      <dt>ملاحظة</dt><dd>{study.diagnosis.note ?? unavailable}</dd>
      <dt>الاستنتاج المسجل</dt><dd>{study.diagnosis.finalDx}</dd>
      <dt>سجل التشخيص</dt><dd>{study.diagnosis.createdBy || unavailable} · {formatClinicDate(study.diagnosis.updatedAt, study.clinicTimeZone)}</dd>
    </dl> : <p>لا يوجد تشخيص محفوظ؛ لم يُولّد تشخيص بديل.</p>}
    <h3>التسجيل والاعتماد حسب السجل</h3>
    <p>سجلها: <bdi>{a.createdBy || unavailable}</bdi> · {formatClinicDate(a.createdAt, study.clinicTimeZone)}</p>
    {a.status === "completed" ? <p>المعتمد المسجل: <bdi>{a.completedBy || unavailable}</bdi> · {a.completedAt ? formatClinicDate(a.completedAt, study.clinicTimeZone) : unavailable}</p> : <p>لم تُعتمد هذه المسودة.</p>}
    <PrintFooter settings={settings} />
  </div></>;
}

function StudyIdentity({ label, study }: { label: string; study: CephPairStudy }) {
  return <div>{label}: <bdi>#{study.id}</bdi> · {CEPH_READ_PHASES[study.phase] ?? study.phase} · {study.xrayDate ?? "تاريخ التصوير غير مسجل"} · {stateText(study.status)}</div>;
}
export function CanonicalCephComparePrint({ pair, patient, settings }: PrintContext & { pair: CanonicalCephComparison }) {
  return <><PrintButton /><div className="sheet sheet-a4" style={{ fontSize: "9pt", lineHeight: 1.45 }}>
    <PrintHeader settings={settings} title="تقرير مقارنة السجلات السيفالومترية المحفوظة · Saved Cephalometric Comparison" />
    <PrintMetadata><PatientIdentity patient={patient} /><StudyIdentity label="الأقدم" study={pair.before} /><StudyIdentity label="الأحدث" study={pair.after} /></PrintMetadata>
    {(pair.before.status === "draft" || pair.after.status === "draft") && <p style={{ color:"#92400e",fontWeight:800 }}>تتضمن المقارنة مسودة غير معتمدة؛ ليست كل القيم نتائج معتمدة.</p>}
    <p>{normNotice} الفرق الرقمي حسابي فقط: الأحدث ناقص الأقدم. لا يثبت قابلية المقارنة السريرية إذا كانت الوحدة أو المعايرة التاريخية مجهولة، ولا يصدر حكم تحسّن أو تراجع.</p>
    {pair.rows.length ? <PrintTableFrame><table className="items" data-testid="canonical-ceph-print-comparison">
      <thead><tr><th>الرمز</th><th>الأقدم</th><th>الأحدث</th><th>الفرق الحسابي فقط</th></tr></thead>
      <tbody>{pair.rows.map(row => <tr key={row.code}><td><bdi>{row.code}</bdi></td><td><bdi>{row.before}</bdi></td><td><bdi>{row.after}</bdi></td><td><bdi>{row.delta}</bdi></td></tr>)}</tbody>
    </table></PrintTableFrame> : <p>لا توجد قياسات محفوظة مشتركة.</p>}
    {pair.onlyBefore.length > 0 && <p>مسجلة في الأقدم فقط، دون فرق: <bdi>{pair.onlyBefore.join("، ")}</bdi></p>}
    {pair.onlyAfter.length > 0 && <p>مسجلة في الأحدث فقط، دون فرق: <bdi>{pair.onlyAfter.join("، ")}</bdi></p>}
    <PrintFooter settings={settings} />
  </div></>;
}
