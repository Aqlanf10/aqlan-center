"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { canonicalPatientGrant, canonicalPatientWorkspace, hasCanonicalPatientScope, readCanonicalWorkspaceLocation, PATIENT_WORKSPACE_TABS, PATIENT_TREATMENT_TABS } from "@/lib/canonical-patient-workspace";
import { createPatientNavigation, patientDestination, patientLocationHref, type PatientLocation } from "@/lib/patient-navigation";
import { PatientPrescriptionHistory, usePatientPrescriptionHistory } from "./PatientPrescriptionHistory";
import { canOpenGovernedCheckout } from "@/lib/reception-handoff";
import type { CheckoutVisitRequest } from "@/lib/checkout-visit-request";
import { PatientCockpit } from "./PatientCockpit";
import { CanonicalPatientCheckout } from "./CanonicalPatientCheckout";
import { CONSENT_TEMPLATES } from "@/lib/consent-templates";
import { parseStoredConsent } from "@/lib/consent-record";
import { PostOpModal } from "@/components/PostOpModal";
import { ArrivalPanel } from "@/components/ArrivalPanel";
import { PatientMaterials } from "@/components/PatientMaterials";
import { CanonicalVisitClinical } from "@/components/CanonicalVisitClinical";
import { PrescriptionModal } from "@/components/PrescriptionModal";
import { CanonicalPatientLabPanel } from "./CanonicalPatientLabPanel";
import { isUnifiedOrthoPreview, unifiedOrthoIntent } from "@/lib/ortho-unit-preview";
import { CanonicalInvoiceLabOrders } from "@/components/LabWorkDraftFields";
import { CanonicalNextSession } from "./CanonicalNextSession";
import { CanonicalCephStudies } from "./CanonicalCephStudies";
import { CanonicalClinicalPlans } from "./CanonicalClinicalPlans";
import { CanonicalPatientCases } from "./CanonicalPatientCases";
import { CanonicalOrthoCases } from "./CanonicalOrthoCases";
import { PatientFamilyPanel } from "@/components/PatientFamilyPanel";
import { CanonicalReferralWork, type ReferralRow } from "./CanonicalReferralWork";
import { CanonicalClinicalDocumentation } from "./CanonicalClinicalDocumentation";
import { PatientDocuments } from "@/components/PatientDocuments";
import { DentalChart } from "@/components/DentalChart";
import { PatientEndo } from "@/components/PatientEndo";
import { PatientNumberEditor } from "@/components/patient/PatientNumberEditor";
import { CanonicalPatientLifecycle } from "./CanonicalPatientLifecycle";
import { useSession } from "@/components/SessionProvider";
import { GENDER_LABEL, ageFromBirthDate, ageFromBirthYear, ageText, type Gender } from "@/lib/patient";
import { STATUS_LABEL } from "@/lib/appointment-lifecycle";
import type { Visit, VisitStatus } from "@/lib/flow";
import { clinicDateString, type Appointment } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { PROBLEM_STATUS_LABEL, type ProblemStatus } from "@/lib/cases";
import { TIMELINE_KIND_LABEL, type TimelineKind } from "@/lib/workflow";
import { CONSENT_CHANNEL_LABEL, CONSENT_SOURCE_LABEL, MANUAL_CONSENT_SOURCES, type ConsentChannel, type ConsentSource, type ConsentState } from "@/lib/patient-identity";

/**
 * ملف المريض في جلسة الهوية الموحّدة (M2).
 *
 * يعرض ما أسقطه الخادم فقط من قراءةٍ واحدة لملف المريض: الهوية والتواصل لكل من
 * يدخل الملف، والملخّص العلاجي والزيارات لمن يملك صلاحية علاجية، والمواعيد بحسب نطاق
 * المواعيد. بقية أقسام الملف تظهر هنا حين تُنقل مساراتها، ولا تُستدعى قبل ذلك.
 */
interface CorePatient {
  id: number; patientNumber: string; fullName: string; phone: string | null; altPhone: string | null;
  gender: Gender; birthYear: number | null; birthDate: string | null; address: string | null;
  guardianName: string | null; guardianPhone: string | null; nationalId: string | null; email: string | null;
  preferredChannel: string | null; flags: string[] | null; createdAt: string;
  medicalAlert?: string | null; note?: string | null; referralSource?: string | null; referredBy?: string | null;
  /** الملخص التشغيلي: وجود تنبيه طبي دون نصه، ووجود حالة تقويم نشطة. */
  hasMedicalAlert?: boolean; activeOrtho?: boolean;
}
interface PatientFileView {
  patient: CorePatient;
  visits?: Visit[];
  appointments?: Appointment[];
  projection: { care: boolean; balances: boolean; appointments: "none" | "own" | "all"; canPrescribe?: boolean };
}

const VISIT_STATUS_LABEL: Record<VisitStatus, string> = { waiting: "في الانتظار", called: "نُودي", in_chair: "على الكرسي", done: "انتهت" };
const CHANNEL_LABEL: Record<string, string> = { whatsapp: "واتساب", sms: "رسالة نصية", email: "بريد", call: "اتصال" };

/**
 * M2 slice 77: endodontics on demand — nothing is read until the section is opened. A
 * clinical grant inside the scope reads; recording needs clinical.visits.document with the
 * clinician link or the owner, plan links clinical.plans.edit (all server-enforced).
 */
function CanonicalEndoSection({ patientId, canWrite, canEditPlans, openVisitId }: { patientId: number; canWrite: boolean; canEditPlans: boolean; openVisitId: number | null }) {
  return (
    <OnDemandSection title="علاج الجذور" testId="canonical-endo">
      <PatientEndo patientId={patientId} canWrite={canWrite} canEditPlans={canEditPlans} openVisitId={openVisitId} />
    </OnDemandSection>
  );
}

/**
 * A clinical section that reads nothing until it is opened (M2 slices 75–77): the patient
 * file stays light and never loads images or clinical detail the user did not ask for.
 */
const OrthoCoreStudioHostLazy = dynamic(
  () => import("@/components/OrthoCoreStudioHost").then((m) => m.OrthoCoreStudioHost),
  { ssr: false, loading: () => <p className="text-sm text-slate-500">جارٍ تحميل وحدة التقويم…</p> },
);

function OnDemandSection({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-2xl border border-slate-200 bg-white p-4" data-testid={testId} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="min-h-11 cursor-pointer text-sm font-bold text-navy-900">{title}</summary>
      {open ? <div className="mt-3">{children}</div> : null}
    </details>
  );
}

const PatientLedgerLazy = dynamic(
  () => import("@/components/PatientLedger").then(m => m.CanonicalPatientLedger),
  { ssr: false, loading: () => <p role="status" className="text-sm text-slate-500">جارٍ تحميل حساب المريض…</p> },
);

/** A changed principal, permission document, scope, or patient retires all mounted
 * sections and pending reads before their projections could be reused. */
export function CanonicalPatientProfile({ patientId, initialSearch = "", checkoutVisitRequest = null }: { patientId: string; initialSearch?: string; checkoutVisitRequest?: CheckoutVisitRequest }) {
  const session = useSession();
  if (!session || !hasCanonicalPatientScope(session)) {
    return <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">الملف غير متاح لهذا الحساب.</p>;
  }
  const authorityKey = JSON.stringify([session.username, session.role, session.isOwner, session.patientScope, session.appointmentScope, [...(session.capabilities ?? [])].sort(), patientId, checkoutVisitRequest]);
  return <CanonicalPatientWorkspace key={authorityKey} patientId={patientId} initialSearch={initialSearch} authorityKey={authorityKey} checkoutVisitRequest={checkoutVisitRequest} />;
}

function CanonicalPatientWorkspace({ patientId, initialSearch, authorityKey, checkoutVisitRequest }: { patientId: string; initialSearch: string; authorityKey: string; checkoutVisitRequest: CheckoutVisitRequest }) {
  const session = useSession();
  const holds = (capability: string) => canonicalPatientGrant(session, capability);
  const [location, setLocation] = useState(() => readCanonicalWorkspaceLocation(initialSearch, Number(patientId)));
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  const navigation = useRef<ReturnType<typeof createPatientNavigation> | null>(null);
  const accountGuard = useRef<(() => boolean) | null>(null);
  const registerAccountGuard = useCallback((guard: () => boolean) => {
    accountGuard.current = guard;
    return () => { if (accountGuard.current === guard) accountGuard.current = null; };
  }, []);
  const [showRx, setShowRx] = useState(false);
  const [arrival, setArrival] = useState<"ready" | "pending" | "review" | "recorded">("ready");
  const [arrivalOpen, setArrivalOpen] = useState(false);
  const rxOpen = useRef(false);
  const updateRxOpen = (open: boolean) => { rxOpen.current = open; setShowRx(open); };
  const go = useCallback((target: string) => {
    const next = patientDestination(target, location);
    navigation.current?.navigate(next);
  }, [location]);
  const previousLocation = useRef(location);

  const canEdit = holds("patients.edit");
  const [file, setFile] = useState<PatientFileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [clinicalVersion, setClinicalVersion] = useState(0);
  const [fileVersion, setFileVersion] = useState(0);
  const canManageNumber = holds("patients.number.manage");
  const canDocument = holds("clinical.visits.document");
  const unifiedOrtho = isUnifiedOrthoPreview(initialSearch);
  // State (rather than render-time refs) retains the last accepted clinical
  // context across other patient tabs; raw search preserves the ceph alias.
  const [orthoIntent, setOrthoIntent] = useState(() => unifiedOrthoIntent(initialSearch, Number(patientId)));
  const [orthoOpen, setOrthoOpen] = useState(() => unifiedOrthoIntent(initialSearch, Number(patientId)).open);
  const acceptLocation = useCallback((search: string) => {
    const next = readCanonicalWorkspaceLocation(search, Number(patientId));
    previousLocation.current = next;
    setLocation(next);
    const intent = unifiedOrthoIntent(search, Number(patientId));
    if (intent.open) {
      setOrthoIntent(intent);
      setOrthoOpen(true);
    }
  }, [patientId]);
  const orthoGuard = useRef<(() => boolean) | null>(null);
  const registerOrthoGuard = useCallback((guard: () => boolean) => {
    orthoGuard.current = guard;
    return () => { if (orthoGuard.current === guard) orthoGuard.current = null; };
  }, []);
  const canViewOrtho = holds("clinical.ortho.view");
  const canViewOldCeph = holds("clinical.xrays.view");
  const canBook = holds("appointments.create") && (session?.isOwner === true || session?.appointmentScope === "own" || session?.appointmentScope === "all");
  const canViewRx = holds("clinical.prescriptions.write");
  const rxHistory = usePatientPrescriptionHistory(file && canViewRx && location.tab === "prescriptions" ? file.patient.id : null, authorityKey);
  const canLeave = useCallback((from: PatientLocation, to: PatientLocation) => {
    if (rxOpen.current && from.tab !== to.tab) return false;
    if (from.tab === "account" && to.tab !== "account" && accountGuard.current && !accountGuard.current()) return false;
    if (from.tab === "treatment" && from.sub === "ortho" && (to.tab !== "treatment" || to.sub !== "ortho" || JSON.stringify(from.context) !== JSON.stringify(to.context)) && orthoGuard.current && !orthoGuard.current()) return false;
    return true;
  }, []);
  useEffect(() => {
    const nav = createPatientNavigation(window, { canLeave: (_from, next) => canLeave(previousLocation.current, next), onChange: () => acceptLocation(window.location.search) });
    navigation.current = nav;
    return () => { nav.dispose(); navigation.current = null; };
  }, [canLeave, acceptLocation]);
  // Same-record links from the studio update Next search params. Preserve the
  // accepted destination and apply the same dirty-draft guard as tab clicks.
  useEffect(() => {
    const next = readCanonicalWorkspaceLocation(initialSearch, Number(patientId));
    if (JSON.stringify(next) === JSON.stringify(previousLocation.current)) return;
    if (canLeave(previousLocation.current, next)) acceptLocation(initialSearch);
    else window.history.replaceState(null, "", patientLocationHref(window.location.href, previousLocation.current));
  }, [initialSearch, patientId, canLeave, acceptLocation]);
  const checkoutAllowed = canOpenGovernedCheckout(session);
  const workspace = canonicalPatientWorkspace(session, file?.projection ?? { care: false, balances: false, appointments: "none" }, checkoutAllowed);
  const tab = workspace.tabs.includes(location.tab) ? location.tab : "summary";
  const sub = workspace.treatmentTabs.includes(location.sub) ? location.sub : workspace.treatmentTabs[0];
  const activeKey = tab === "treatment" ? `treatment:${sub}` : tab;
  useEffect(() => {
    if (file) setVisited(current => current.has(activeKey) ? current : new Set([...current, activeKey]));
  }, [activeKey, file]);


  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}`, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok || !payload || payload.patient?.id !== Number(patientId) || !payload.projection || typeof payload.projection.care !== "boolean" || typeof payload.projection.balances !== "boolean" || !["none", "own", "all"].includes(payload.projection.appointments)) {
          setFile(null); setError(payload?.message ?? "تعذّر تحميل ملف المريض."); return;
        }
        setError(null); setFile(payload as PatientFileView);
      } catch {
        if (!cancelled) { setFile(null); setError("تعذّر الاتصال بالخادم."); }
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [patientId, fileVersion]);

  if (error) {
    return (
      <main className="mx-auto max-w-3xl space-y-3">
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
        <a href="/patients" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-navy-800">العودة إلى المرضى</a>
      </main>
    );
  }
  if (!file) return <p className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">جارٍ تحميل الملف…</p>;

  const { patient, projection } = file;

  // Retain already-open forms under their original principal to avoid dropping
  // unsaved in-memory drafts on a tab switch. Unopened sections are never mounted.
  // Permissions are re-evaluated before every render; the outer authority key
  // removes all retained panels on any session/grant/scope change.
  const panel = (id: string, allowed: boolean, children: ReactNode) =>
    allowed && (activeKey === id || visited.has(id)) ? (
      <section key={id} hidden={activeKey !== id} className="min-w-0 space-y-3" data-testid={`canonical-workspace-panel-${id}`}>{children}</section>
    ) : null;
  const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
  const age = patient.birthDate ? ageFromBirthDate(patient.birthDate, today) : ageFromBirthYear(patient.birthYear, today);
  const todaysVisits = (file.visits ?? []).filter(visit => visit.patientId === patient.id &&
    clinicDateString(new Date(visit.arrivedAt), CLINIC_ZONE_FALLBACK) === today);
  const openToday = todaysVisits.find(visit => visit.status !== "done");
  const shortcuts = checkoutVisitRequest === null && !editing && !(tab === "treatment" && orthoOpen);
  const mayArrive = shortcuts && holds("visits.manage");
  const showCockpit = mayArrive && (session?.isOwner === true || session?.patientScope === "all") &&
    (tab === "summary" || tab === "today") && !showRx && !arrivalOpen && arrival !== "pending" && arrival !== "review";
  const mayPrescribe = projection.care && canViewRx && projection.canPrescribe === true && checkoutVisitRequest === null;
  async function arrive() {
    if (!mayArrive || arrival !== "ready" || openToday || !window.confirm("تسجيل وصول " + patient.fullName + " بدون موعد وإضافته إلى انتظار اليوم؟")) return;
    setArrival("pending");
    try {
      const response = await fetch("/api/visits", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId: patient.id, patientName: patient.fullName, patientPhone: patient.phone ?? "", note: "وصول من ملف المريض" }),
      });
      const created = await response.json().catch(() => null);
      if (!response.ok || !Number.isSafeInteger(created?.id) || created.id <= 0 ||
          created.patientId !== patient.id || created.status !== "waiting") {
        setArrival("review"); return;
      }
      setArrival("recorded"); setArrivalOpen(true);
    } catch {
      setArrival("review");
    }
  }
  return (
    <main className={`mx-auto min-w-0 space-y-4 p-3 sm:px-4 sm:pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] ${tab === "treatment" && sub === "ortho" && orthoOpen && canViewOrtho ? "w-full max-w-[96rem]" : "max-w-5xl"}`} data-testid="canonical-patient-profile">
      {showCockpit && <PatientCockpit patientId={patient.id} patientName={patient.fullName} patientPhone={patient.phone}
        fallbackAlert={projection.care ? patient.medicalAlert ?? null : null} summary={null}
        onOpenTab={workspace.tabs.includes("today") ? () => go("today") : undefined}
        onChanged={() => setFileVersion(version => version + 1)} />}
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold leading-tight text-navy-900 [overflow-wrap:anywhere]">{patient.fullName}</h1>
            <p className="mt-1 text-xs font-semibold text-slate-600">
              {GENDER_LABEL[patient.gender] ?? ""}{age != null ? ` • ${ageText(age)}` : ""}
            </p>
          </div>
          <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs font-bold text-slate-600">{patient.patientNumber}</span>
        </div>
        {patient.medicalAlert ? (
          <p role="note" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-bold text-red-700">⚠ {patient.medicalAlert}</p>
        ) : patient.hasMedicalAlert ? (
          <p role="note" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-800">⚠ يوجد تنبيه طبي — نسّق مع الطبيب قبل الحجز</p>
        ) : null}
        {patient.activeOrtho ? (
          <p className="mt-2 inline-block rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-bold text-indigo-700">حالة تقويم نشطة</p>
        ) : null}
        {patient.flags?.length ? (
          <p className="mt-2 flex flex-wrap gap-1.5">
            {patient.flags.map(flag => <span key={flag} className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-700">🏷️ {flag}</span>)}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {patient.phone ? <a href={`tel:${patient.phone}`} dir="ltr" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 px-3 text-sm font-bold text-navy-800">{patient.phone}</a>
            : <span className="text-xs font-semibold text-amber-700">بلا رقم جوال — لا يمكن تذكيره</span>}
          {patient.altPhone ? <a href={`tel:${patient.altPhone}`} dir="ltr" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 px-3 text-sm font-bold text-navy-800">{patient.altPhone}</a> : null}
        </div>
        {shortcuts && <div className="mt-2 flex flex-wrap gap-2 text-xs font-bold">
          {projection.care && (session?.isOwner || session?.role === "doctor") && !arrivalOpen && !showRx && (tab === "summary" || tab === "today") ? <PatientPrintActions patientId={patient.id} patientName={patient.fullName} stored={canViewOldCeph} /> : null}
          {mayPrescribe && (tab === "summary" || tab === "prescriptions") ? <button type="button" className="min-h-11 rounded-xl border px-3 text-navy-800" data-testid="patient-prescription-new" onClick={() => updateRxOpen(true)}>℞ وصفة طبية</button> : null}
          {canBook && (projection.appointments === "own" || projection.appointments === "all") ? <Link href={`/appointments?bookPatient=${patient.id}&bookName=${encodeURIComponent(patient.fullName)}`} prefetch={false} className="inline-flex min-h-11 items-center rounded-xl border px-3 text-navy-800">حجز موعد</Link> : null}
          {mayArrive && (openToday || arrival === "recorded" ? <Link href="/visits" prefetch={false} className="inline-flex min-h-11 items-center rounded-xl border px-3 text-navy-800">متابعة وصول اليوم</Link>
            : arrival === "review" ? <p role="alert">تعذّر تأكيد الوصول. راجع <Link href="/visits" className="underline" prefetch={false}>قائمة اليوم</Link> قبل أي محاولة جديدة.</p>
            : <button type="button" disabled={arrival === "pending"} onClick={() => void arrive()} className="min-h-11 rounded-xl border px-3 text-navy-800 disabled:opacity-60">تسجيل وصول بدون موعد</button>)}
          {projection.balances && holds("finance.patient-ledger.view") && holds("finance.payments.collect") && tab !== "account" ? <button type="button" className="min-h-11 rounded-xl bg-emerald-700 px-3 text-white" onClick={() => go("account")}>الحساب والتحصيل</button> : null}
        </div>}
      </header>
      {mayPrescribe && showRx ? <PrescriptionModal patientId={patient.id} patientName={patient.fullName} medicalAlert={patient.medicalAlert} patientContextStatus="ready" defaultDoctorName={session?.displayName} isOpen onClose={() => { updateRxOpen(false); if (tab === "prescriptions") rxHistory.refresh(); }} /> : null}
      {mayArrive && arrival === "recorded" && arrivalOpen ? <ArrivalPanel governed patientId={patient.id} onClose={() => { setArrivalOpen(false); setFileVersion(n => n + 1); }} /> : null}

      <nav aria-label="أقسام ملف المريض" className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2">
        {PATIENT_WORKSPACE_TABS.filter(([id]) => workspace.tabs.includes(id)).map(([id, label, icon]) => (
          <button key={id} type="button" onClick={() => go(id)} data-testid={`patient-tab-${id}`}
            aria-current={tab === id ? "page" : undefined}
            aria-description={id === "today" && openToday ? "توجد زيارة مفتوحة اليوم" : undefined}
            className={`min-h-11 rounded-xl px-3 py-2 text-xs font-bold transition-colors ${tab === id ? "bg-navy-800 text-white shadow-xs" : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"}`}>
            <span aria-hidden="true" className="ml-1">{icon}</span>{label}
            {id === "today" && openToday ? <span aria-hidden="true" data-testid="patient-today-open-badge"> ●</span> : null}
          </button>
        ))}
      </nav>
      {location.tab !== tab ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">القسم المطلوب غير متاح ضمن صلاحيات هذا الحساب.</p> : null}
      {tab === "treatment" ? (
        <nav aria-label="أقسام العلاج" className="min-w-0">
          <label className="block sm:hidden text-xs font-bold text-navy-900">قسم العلاج
            <select data-testid="patient-treatment-section" value={sub} onChange={event => go(event.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3">
              {PATIENT_TREATMENT_TABS.filter(([id]) => workspace.treatmentTabs.includes(id)).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
            </select>
          </label>
          <div className="hidden min-w-0 grid-cols-4 gap-1.5 sm:grid">
          {PATIENT_TREATMENT_TABS.filter(([id]) => workspace.treatmentTabs.includes(id)).map(([id, label, icon]) => (
            <button key={id} type="button" onClick={() => go(id)} data-testid={`patient-subtab-${id}`}
              aria-current={sub === id ? "page" : undefined}
              className={`min-h-11 rounded-xl px-2 py-2 text-xs font-bold text-start ${sub === id ? "bg-navy-800 text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"}`}>
              <span aria-hidden="true" className="ml-1">{icon}</span>{label}
            </button>
          ))}
          </div>
        </nav>
      ) : null}
      {panel("summary", true, <>
      {canEdit && editing ? (
        <PatientEditForm patient={patient} care={projection.care} patientId={patientId}
          onCancel={() => setEditing(false)}
          onSaved={saved => { setFile(current => current ? { ...current, patient: { ...current.patient, ...saved } } : current); setEditing(false); }} />
      ) : null}
      {canManageNumber ? (
        /* M2 slice 78: the dedicated number command — patients.number.manage inside the scope (server-enforced). */
        <div data-testid="canonical-patient-number"><PatientNumberEditor key={`${patientId}:${session?.username ?? ""}`} patientId={patient.id} canManage onChanged={() => setFileVersion(version => version + 1)} /></div>
      ) : null}
      <section aria-labelledby="canonical-patient-details" className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id="canonical-patient-details" className="text-sm font-bold text-navy-900">البيانات الأساسية</h2>
          {canEdit && !editing ? (
            <button type="button" onClick={() => setEditing(true)} className="min-h-11 rounded-xl border border-slate-300 px-3 text-xs font-bold text-navy-800">تعديل البيانات</button>
          ) : null}
        </div>
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <Detail label="العنوان" value={patient.address} />
          <Detail label="وليّ الأمر" value={[patient.guardianName, patient.guardianPhone].filter(Boolean).join(" — ") || null} />
          <Detail label="رقم الهوية" value={patient.nationalId} />
          <Detail label="البريد" value={patient.email} ltr />
          <Detail label="قناة التواصل المفضّلة" value={patient.preferredChannel ? CHANNEL_LABEL[patient.preferredChannel] ?? patient.preferredChannel : null} />
          {projection.care ? <Detail label="مصدر الإحالة" value={[patient.referralSource, patient.referredBy].filter(Boolean).join(" — ") || null} /> : null}
          {projection.care ? <Detail label="ملاحظة" value={patient.note ?? null} /> : null}
        </dl>
      </section>

      {file.visits ? (
        <section aria-labelledby="canonical-patient-visits" className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 id="canonical-patient-visits" className="mb-2 text-sm font-bold text-navy-900">الزيارات الأخيرة</h2>
          {file.visits.length === 0 ? <p className="text-sm text-slate-500">لا زيارات مسجّلة.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {file.visits.map(visit => (
                <li key={visit.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="font-semibold text-slate-700">{new Date(visit.arrivedAt).toLocaleString("ar-YE-u-nu-latn", { dateStyle: "medium", timeStyle: "short" })}</span>
                  <span className="rounded-lg bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">{VISIT_STATUS_LABEL[visit.status] ?? visit.status}</span>
                  <Link href={`/visits/${visit.id}`} prefetch={false} className="min-h-11 inline-flex items-center font-bold text-navy-800 underline">فتح الزيارة</Link>
                  <CanonicalNextSession visitId={visit.id} patientId={patient.id} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {file.appointments ? (
        <section aria-labelledby="canonical-patient-appointments" className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 id="canonical-patient-appointments" className="text-sm font-bold text-navy-900">
              المواعيد{projection.appointments === "own" ? " (مواعيدك مع المريض)" : ""}
            </h2>
          </div>
          {file.appointments.length === 0 ? <p className="text-sm text-slate-500">لا مواعيد.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {file.appointments.map(appointment => (
                <li key={appointment.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="font-semibold text-slate-700 ltr-nums">{appointment.scheduledDate} {appointment.scheduledTime}</span>
                  <span className="text-xs text-slate-600">{appointment.doctorName ?? ""}</span>
                  <span className="rounded-lg bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">{STATUS_LABEL[appointment.status] ?? appointment.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {projection.care ? <PlannedVisitsPanel patientId={patientId}
        canBook={canBook} /> : null}
      <ContactConsentPanel patientId={patientId} canRecord={canEdit} />
      {/* M2 slice 72: family members inside the patient scope; balances only with the ledger grant (server-enforced). */}
      <PatientFamilyPanel patientId={patient.id} patientName={patient.fullName} patientPhone={patient.phone ?? null} />
{projection.care ? <ClinicalPanels key={`${clinicalVersion}:history`} section="history" patientId={patientId}
           canManageReferrals={holds("clinical.referrals.manage")}
           appointments={(file.appointments ?? []).map(item => ({ id: item.id, date: item.scheduledDate, time: item.scheduledTime, status: item.status }))} /> : null}
      <TimelinePanel patientId={patientId} />
      {/* M2 slice 79: merge and delete by their own grants (server-enforced). */}
      <CanonicalPatientLifecycle patientId={patient.id} patientNumber={patient.patientNumber}
        canMerge={session?.isOwner === true || (session?.capabilities ?? []).includes("patients.merge")}
        canDelete={session?.isOwner === true || (session?.capabilities ?? []).includes("patients.delete")}
        onMerged={() => setFileVersion(version => version + 1)} onDeleted={() => { window.location.assign("/patients"); }} />


      </>)}
      {panel("today", workspace.tabs.includes("today"), checkoutVisitRequest !== null ? (
        checkoutAllowed && typeof checkoutVisitRequest === "number" ? <CanonicalPatientCheckout patientId={patient.id} visitId={checkoutVisitRequest} patientName={patient.fullName} /> : <p role="alert">تعذّر التحقق من طلب التحصيل. لم تُفتح زيارة بديلة.</p>
      ) : !projection.care ? <Link prefetch={false} className="font-bold text-navy-800 underline" href="/visits">اختيار زيارة من سجل التحصيل والخروج</Link> : <>
        <section aria-label="زيارة اليوم" className="space-y-3">
          {openToday ? <CanonicalVisitClinical key={openToday.id} visitId={openToday.id} /> : <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm"><p>{todaysVisits.length ? "اكتملت زيارات اليوم." : "لا توجد زيارة مفتوحة اليوم."}</p><Link href="/visits" prefetch={false} className="font-bold text-navy-800 underline">قائمة اليوم</Link></div>}
          {todaysVisits.filter(visit => visit !== openToday).map(visit => <Link key={visit.id} href={`/visits/${visit.id}`} prefetch={false} className="block rounded-xl border bg-white p-3 font-semibold text-navy-900">{new Date(visit.arrivedAt).toLocaleTimeString("ar-YE", {timeZone: CLINIC_ZONE_FALLBACK})} · {VISIT_STATUS_LABEL[visit.status]}</Link>)}
        </section>
        {canDocument ? <CanonicalClinicalDocumentation patientId={patient.id} patientName={patient.fullName} medicalAlert={patient.medicalAlert ?? null} onChanged={() => setClinicalVersion(version => version + 1)} /> : null}
      </>)}
      {panel("account", workspace.tabs.includes("account"), projection.balances && holds("finance.patient-ledger.view")
        ? <PatientLedgerLazy patientId={patient.id} displayPatientName={patient.fullName} allowCollect={checkoutVisitRequest === null} onNavigationGuardChange={registerAccountGuard} onClinicalChange={() => setFileVersion(version => version + 1)} />
        : holds("finance.invoices.view") && holds("clinical.lab.view") ? <OnDemandSection title="إرساليات المختبر المرتبطة بالفواتير" testId="canonical-invoice-lab-orders"><CanonicalInvoiceLabOrders patientId={patient.id} /></OnDemandSection> : null)}
      {panel("prescriptions", workspace.tabs.includes("prescriptions"), <PatientPrescriptionHistory patientId={patient.id} {...rxHistory} />)}
      {panel("files", workspace.tabs.includes("files"), <>
      {session?.isOwner === true || (session?.capabilities?.some(c => c === "clinical.xrays.view" || c === "clinical.xrays.upload") && (session.patientScope === "own" || session.patientScope === "all"))
        ? <OnDemandSection title="الأشعة والمستندات" testId="canonical-documents">
          {/* M2 slice 75: X-rays and documents inside the patient scope; upload, hide and photo by their own grants (server-enforced). Images load only after opening. */}
          <PatientDocuments patientId={patient.id} />
        </OnDemandSection> : null}
      {session && canViewOldCeph && (!unifiedOrtho || !canViewOrtho)
        ? <CanonicalCephStudies key={JSON.stringify([session.username, session.patientScope, session.capabilities, patientId])} patientId={patientId} ownerKey={session.username} canAnalyze={!unifiedOrtho && (session.isOwner === true || !!session.capabilities?.includes("clinical.ceph.analyze"))} canCreate={!unifiedOrtho && (session.isOwner === true || !!session.capabilities?.includes("clinical.xrays.upload"))} /> : null}

      </>)}
      {panel("treatment:chart", workspace.treatmentTabs.includes("chart"), <>
      {projection.care ? (
        <OnDemandSection title="مخطط الأسنان" testId="canonical-dental-chart">
          {/* M2 slice 76: a clinical grant inside the patient scope; recording by clinical.visits.document with the clinician link or the owner (server-enforced). */}
          <DentalChart patientId={patient.id} canEdit={canDocument} />
        </OnDemandSection>
      ) : null}

      </>)}
      {panel("treatment:plans", workspace.treatmentTabs.includes("plans"), <>
      {session?.isOwner === true || (session?.capabilities?.includes("clinical.plans.view") && (session.patientScope === "own" || session.patientScope === "all"))
        ? <CanonicalClinicalPlans key={`${session.username}:${session.patientScope}:${patientId}`} patientId={patientId} /> : null}


      </>)}
      {panel("treatment:cases", workspace.treatmentTabs.includes("cases"), <>
{projection.care ? <ClinicalPanels key={`${clinicalVersion}:problems`} section="problems" patientId={patientId}
           canManageReferrals={holds("clinical.referrals.manage")}
           appointments={(file.appointments ?? []).map(item => ({ id: item.id, date: item.scheduledDate, time: item.scheduledTime, status: item.status }))} /> : null}
      {session?.isOwner === true || (session?.capabilities?.some(c => ["clinical.plans.view", "clinical.visits.document", "clinical.xrays.view"].includes(c)) && (session.patientScope === "own" || session.patientScope === "all"))
        ? <CanonicalPatientCases key={JSON.stringify([session.username, session.patientScope, session.capabilities, patientId])} patientId={patientId}
          ownerKey={session.username} canDocument={session.isOwner === true || !!session.capabilities?.includes("clinical.visits.document")} canEdit={session.isOwner === true || !!session.capabilities?.includes("clinical.plans.edit")} /> : null}

      </>)}
      {panel("treatment:endo", workspace.treatmentTabs.includes("endo"), <>
      {projection.care ? (
        <CanonicalEndoSection patientId={patient.id} canWrite={canDocument}
          canEditPlans={session?.isOwner === true || (session?.capabilities ?? []).includes("clinical.plans.edit")}
          openVisitId={(file.visits ?? []).find(visit => visit.status !== "done")?.id ?? null} />
      ) : null}

      </>)}
      {panel("treatment:ortho", workspace.treatmentTabs.includes("ortho"), <>
      {unifiedOrtho && session && canViewOrtho ? (
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4" aria-label="العلاج">
          <h2 className="mb-2 text-sm font-bold text-navy-900">العلاج</h2>
          <button type="button" aria-expanded={orthoOpen} aria-controls="unified-ortho-content"
            onClick={() => { if (!orthoOpen || !orthoGuard.current || orthoGuard.current()) setOrthoOpen(!orthoOpen); }}
            className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-bold text-navy-900">وحدة التقويم</button>
          {orthoOpen ? <div id="unified-ortho-content" data-testid="unified-ortho-unit" className="mt-3 w-full min-w-0">
            {orthoIntent.invalid ? <p role="alert">تعذّر التحقق من حالة التقويم المطلوبة. لم تُفتح حالة بديلة.</p> :
              <OrthoCoreStudioHostLazy key={orthoIntent.context?.orthoCaseId ?? "default"} unified patientId={patient.id} context={orthoIntent.context}
                onNavigationGuardChange={registerOrthoGuard}
                savedCaseDetails={<CanonicalOrthoCases patientId={patientId} ownerKey={session.username} canDocument={canDocument} canEdit={holds("clinical.ortho.edit")} canReadCoverage={holds("finance.agreements.manage")} />}
                savedCephStudies={canViewOldCeph ? <CanonicalCephStudies patientId={patientId} ownerKey={session.username} canAnalyze={false} /> : undefined} />}
          </div> : null}
        </section>
      ) : !unifiedOrtho && session && canViewOrtho ? (
          <>
            <CanonicalOrthoCases key={`${session.username}:${session.patientScope}:${session.capabilities?.join(",")}:${patientId}`} patientId={patientId} ownerKey={session.username} canDocument={canDocument} canEdit={session.isOwner === true || !!session.capabilities?.includes("clinical.ortho.edit")} canReadCoverage={session.isOwner === true || session.capabilities?.includes("finance.agreements.manage") === true} />
            <OnDemandSection title="فتح استوديو OrthoCore المتقدم" testId="canonical-orthocore-studio">
              <OrthoCoreStudioHostLazy patientId={patient.id} onNavigationGuardChange={registerOrthoGuard} onOpenAccount={workspace.tabs.includes("account") ? () => go("account") : undefined} onClinicalChange={() => setFileVersion(version => version + 1)} />
            </OnDemandSection>
          </>
        ) : null}

        {canViewOldCeph && !unifiedOrtho ? <button type="button" className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-navy-800" onClick={() => go("files")}>فتح دراسات السيفالومتري</button> : null}
      </>)}
      {panel("treatment:lab", workspace.treatmentTabs.includes("lab"), <>
        <CanonicalPatientLabPanel patientId={patient.id} patientName={patient.fullName} patientNumber={patient.patientNumber} />
      </>)}
      {panel("treatment:referrals", workspace.treatmentTabs.includes("referrals"), <>
{projection.care ? <ClinicalPanels key={`${clinicalVersion}:referrals`} section="referrals" patientId={patientId}
           canManageReferrals={holds("clinical.referrals.manage")}
           appointments={(file.appointments ?? []).map(item => ({ id: item.id, date: item.scheduledDate, time: item.scheduledTime, status: item.status }))} /> : null}
      </>)}
      {panel("treatment:materials", workspace.treatmentTabs.includes("materials"), <PatientMaterials readOnly patientId={patient.id} />)}
      <a href="/patients" className="inline-flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-navy-800">العودة إلى المرضى</a>
    </main>
  );
}

function Detail({ label, value, ltr }: { label: string; value: string | null; ltr?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-slate-500">{label}</dt>
      <dd className="font-semibold text-slate-800 [overflow-wrap:anywhere]" dir={ltr ? "ltr" : undefined}>{value || "—"}</dd>
    </div>
  );
}

/** قراءةٌ واحدة لقسمٍ من الملف عبر مساره الموحّد؛ الخطأ يُعرض نصًّا عربيًّا محدودًا. */
function usePatientSection<T>(url: string | null, version = 0): { data: T | null; error: string | null } {
  const key = JSON.stringify([url, version]);
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        setState(response.ok ? { key, data: payload as T, error: null } : { key, data: null, error: payload?.message ?? "تعذّر التحميل." });
      } catch {
        if (!controller.signal.aborted) setState({ key, data: null, error: "تعذّر الاتصال بالخادم." });
      }
    })();
    return () => controller.abort();
  }, [url, key]);
  return url && state?.key === key ? state : { data: null, error: null };
}

// The chart only offers the tools to clinical users inside the current
// projection. Each print route separately checks the live canonical scope.
function PatientPrintActions({ patientId, patientName, stored }: { patientId: number; patientName: string; stored: boolean }) {
  const [pane, setPane] = useState<"consent" | "post-op" | null>(null);
  const [template, setTemplate] = useState("");
  const consentId = useId();
  return <>
    <a href={`/print/dossier/${patientId}`} target="_blank" rel="noopener noreferrer" title="طباعة الملف الطبي السريري الشامل A4"
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 hover:bg-slate-50">
      <span>🖨️</span><span>الملف الشامل</span>
    </a>
    <button type="button" className="min-h-11 rounded-xl border px-3 text-navy-800" aria-expanded={pane === "consent"}
      aria-controls={consentId} onClick={() => setPane(pane === "consent" ? null : "consent")}>إقرارات الموافقة</button>
    <button type="button" className="min-h-11 rounded-xl border px-3 text-emerald-800"
      onClick={() => setPane("post-op")}>إرشادات العناية بعد العلاج</button>
    {pane === "post-op" && <PostOpModal governedPreview isOpen patientId={patientId} patientName={patientName} onClose={() => setPane(null)} />}
    {pane === "consent" && <section id={consentId} aria-label="إقرارات الموافقة" className="w-full min-w-0 space-y-3 rounded-xl border bg-slate-50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="grid w-full min-w-0 gap-1 text-slate-700">نموذج غير موقّع للقراءة والتوقيع باليد
          <select className="min-h-11 w-full min-w-0 rounded-lg border bg-white px-2" value={template} onChange={event => setTemplate(event.target.value)}>
            <option value="">اختر الإجراء</option>
            {CONSENT_TEMPLATES.map(form => <option key={form.id} value={form.id}>{form.procedureName}</option>)}
          </select>
        </label>
        {CONSENT_TEMPLATES.some(form => form.id === template) &&
          <a className="text-navy-800 underline" href={`/print/consent/${patientId}?templateId=${encodeURIComponent(template)}`}
            target="_blank" rel="noopener noreferrer">معاينة النموذج غير الموقّع</a>}
      </div>
      {stored && <ConsentHistory patientId={patientId} />}
    </section>}
  </>;
}

interface StoredDocument {
  patientId: number; id: number; kind: string; removedAt: string | null; isImage: boolean;
  note: string | null; title: string; takenOn: string | null;
}

// No photo or signature bytes are fetched to populate this list. A print
// preview receives the stored record ID only, never a template override.
function ConsentHistory({ patientId }: { patientId: number }) {
  const list = usePatientSection<{ documents: StoredDocument[] }>(`/api/patients/${patientId}/documents`);
  if (list.error) return <p role="alert">{list.error}</p>;
  if (!list.data) return <p role="status">جارٍ تحميل الإقرارات المحفوظة…</p>;
  const rows = list.data.documents;
  if (!Array.isArray(rows) || rows.some(row => row?.patientId !== patientId || !Number.isSafeInteger(row.id) || row.id <= 0))
    return <p role="alert">تعذّر التحقق من سجل الإقرارات.</p>;
  const records = rows.filter(row => row.kind === "consent" && row.removedAt === null);
  return <div className="space-y-2">
    <h2 className="text-sm font-bold text-navy-900">الإقرارات المحفوظة</h2>
    {!records.length ? <p>لا توجد إقرارات محفوظة.</p> : records.map(row =>
      <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white p-2">
        <span className="min-w-0 [overflow-wrap:anywhere]">{row.title} · #{row.id} {row.takenOn}</span>
        {row.isImage === true && typeof row.note === "string" && parseStoredConsent(row.note) ?
          <a href={`/print/consent/${patientId}?docId=${row.id}`} target="_blank" rel="noopener noreferrer"
            className="text-navy-800 underline">معاينة الإقرار المحفوظ #{row.id}</a>
          : <span className="text-amber-800">المرفق ليس سجل توقيع قابلًا لإعادة الطباعة.</span>}
      </div>)}
  </div>;
}

interface MedicalHistoryView {
  alerts: { label: string; severity: string }[];
  review: { due: boolean; months: number };
  latest: { recordedAt: string } | null;
  vitals: { id: number; recordedAt: string; bpSystolic: number | null; bpDiastolic: number | null; pulse: number | null; spo2: number | null; glucose: number | null; temperature: number | null }[];
}
interface ProblemView { id: number; label: string; site: string | null; status: ProblemStatus; caseTitle: string | null }

/** الأقسام السريرية: لمن أسقط له الخادم المجموعة العلاجية فقط (المسار يفرضها أيضًا). */
function ClinicalPanels({ patientId, canManageReferrals, appointments, section }: {
  section: "history" | "problems" | "referrals";
  patientId: string; canManageReferrals: boolean; appointments: { id: number; date: string; time: string | null; status: string }[];
}) {
  const [referralVersion, setReferralVersion] = useState(0);
  const id = encodeURIComponent(patientId);
  const history = usePatientSection<MedicalHistoryView>(section === "history" ? `/api/patients/${id}/medical-history` : null);
  const problems = usePatientSection<ProblemView[]>(section === "problems" ? `/api/patients/${id}/problems` : null);
  const referrals = usePatientSection<ReferralRow[]>(section === "referrals" ? `/api/patients/${id}/referrals` : null, referralVersion);
  const latestVitals = history.data?.vitals[0] ?? null;
  return (
    <>
      {section === "history" ? <section aria-labelledby="canonical-patient-history" className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 id="canonical-patient-history" className="mb-2 text-sm font-bold text-navy-900">التاريخ الطبي والعلامات الحيوية</h2>
        {history.error ? <p role="alert" className="text-sm text-red-700">{history.error}</p> : !history.data ? <p className="text-sm text-slate-500">جارٍ التحميل…</p> : (
          <div className="space-y-2 text-sm">
            {history.data.alerts.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {history.data.alerts.map(alert => <li key={alert.label} className="rounded-lg border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">⚠ {alert.label}</li>)}
              </ul>
            ) : <p className="text-slate-600">لا تنبيهات من آخر تاريخ طبي.</p>}
            {!history.data.latest ? <p className="font-semibold text-amber-800">لم يُسجَّل تاريخ طبي بعد.</p>
              : history.data.review.due ? <p className="font-semibold text-amber-800">التاريخ الطبي يحتاج مراجعة (أقدم من {history.data.review.months} أشهر).</p> : null}
            {latestVitals ? (
              <p className="text-slate-700 ltr-nums" data-testid="canonical-latest-vitals">
                آخر قياس: {latestVitals.bpSystolic != null && latestVitals.bpDiastolic != null ? `الضغط ${latestVitals.bpSystolic}/${latestVitals.bpDiastolic}` : ""}
                {latestVitals.pulse != null ? ` • النبض ${latestVitals.pulse}` : ""}{latestVitals.spo2 != null ? ` • الأكسجين ${latestVitals.spo2}%` : ""}
                {latestVitals.glucose != null ? ` • السكر ${latestVitals.glucose}` : ""}
              </p>
            ) : <p className="text-slate-600">لا علامات حيوية مسجّلة.</p>}
          </div>
        )}
      </section> : null}
      {section === "problems" ? <section aria-labelledby="canonical-patient-problems" className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 id="canonical-patient-problems" className="mb-2 text-sm font-bold text-navy-900">قائمة المشاكل</h2>
        {problems.error ? <p role="alert" className="text-sm text-red-700">{problems.error}</p> : !problems.data ? <p className="text-sm text-slate-500">جارٍ التحميل…</p>
          : problems.data.length === 0 ? <p className="text-sm text-slate-500">لا مشاكل مسجّلة.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {problems.data.map(problem => (
                <li key={problem.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="font-semibold text-slate-800 [overflow-wrap:anywhere]">{problem.label}{problem.site ? ` — ${problem.site}` : ""}</span>
                  <span className="rounded-lg bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">{PROBLEM_STATUS_LABEL[problem.status] ?? problem.status}</span>
                </li>
              ))}
            </ul>
          )}
      </section> : null}
      {section === "referrals" ? <section aria-labelledby="canonical-patient-referrals" className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 id="canonical-patient-referrals" className="mb-2 text-sm font-bold text-navy-900">الإحالات</h2>
        {referrals.error ? <p role="alert" className="text-sm text-red-700">{referrals.error}</p> : !referrals.data ? <p className="text-sm text-slate-500">جارٍ التحميل…</p>
          : <CanonicalReferralWork patientId={patientId} referrals={referrals.data} appointments={appointments} canManage={canManageReferrals}
            onChanged={() => setReferralVersion(version => version + 1)} />}
      </section> : null}
    </>
  );
}

interface ConsentView { mode: "opt_in" | "opt_out"; states?: Record<ConsentChannel, ConsentState> }
const CONSENT_STATE_LABEL: Record<ConsentState, string> = { granted: "موافق", withdrawn: "سحب موافقته", unknown: "غير مسجّل" };

/** موافقات التواصل: لكل من يدخل الملف (الهوية والتواصل). التسجيل يتبع مساره عند نقله. */
function ContactConsentPanel({ patientId, canRecord }: { patientId: string; canRecord: boolean }) {
  const [version, setVersion] = useState(0);
  const consent = usePatientSection<ConsentView>(`/api/patients/${encodeURIComponent(patientId)}/contact?v=${version}`);
  return (
    <section aria-labelledby="canonical-patient-consent" className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 id="canonical-patient-consent" className="mb-2 text-sm font-bold text-navy-900">موافقات التواصل</h2>
      {consent.error ? <p role="alert" className="text-sm text-red-700">{consent.error}</p> : !consent.data ? <p className="text-sm text-slate-500">جارٍ التحميل…</p> : (
        <ul className="flex flex-wrap gap-1.5 text-xs">
          {(Object.entries(consent.data.states ?? {}) as [ConsentChannel, ConsentState][]).map(([channel, state]) => (
            <li key={channel} className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 font-bold text-slate-700">
              {CONSENT_CHANNEL_LABEL[channel] ?? channel}: {CONSENT_STATE_LABEL[state] ?? state}
            </li>
          ))}
        </ul>
      )}
      {canRecord ? <ConsentRecordForm patientId={patientId} onRecorded={() => setVersion(value => value + 1)} /> : null}
    </section>
  );
}

/** تسجيل موافقة تواصل: صلاحية patients.edit، والخادم يتحقق من النطاق ويدقّق ذرّيًا. */
function ConsentRecordForm({ patientId, onRecorded }: { patientId: string; onRecorded: () => void }) {
  const uid = useId();
  const [channel, setChannel] = useState<ConsentChannel>("whatsapp");
  const [granted, setGranted] = useState(true);
  const [source, setSource] = useState<ConsentSource>("in_person");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit() {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/contact`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel, granted, source }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setMessage({ ok: false, text: payload?.message ?? "تعذّر حفظ الموافقة." }); return; }
      setMessage({ ok: true, text: "سُجّلت الموافقة." });
      onRecorded();
    } catch { setMessage({ ok: false, text: "تعذّر الاتصال بالخادم. لم يُعتبر التسجيل محفوظًا." }); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3" data-testid="consent-record-form">
      <label className="text-xs font-bold text-navy-900" htmlFor={`${uid}-channel`}>القناة
        <select id={`${uid}-channel`} value={channel} onChange={event => setChannel(event.target.value as ConsentChannel)} className="mt-1 block min-h-11 rounded-xl border border-slate-300 px-2 text-sm">
          {(Object.keys(CONSENT_CHANNEL_LABEL) as ConsentChannel[]).map(value => <option key={value} value={value}>{CONSENT_CHANNEL_LABEL[value]}</option>)}
        </select>
      </label>
      <label className="text-xs font-bold text-navy-900" htmlFor={`${uid}-granted`}>الموافقة
        <select id={`${uid}-granted`} value={granted ? "yes" : "no"} onChange={event => setGranted(event.target.value === "yes")} className="mt-1 block min-h-11 rounded-xl border border-slate-300 px-2 text-sm">
          <option value="yes">موافق</option><option value="no">غير موافق</option>
        </select>
      </label>
      <label className="text-xs font-bold text-navy-900" htmlFor={`${uid}-source`}>كيف أُخذت
        <select id={`${uid}-source`} value={source} onChange={event => setSource(event.target.value as ConsentSource)} className="mt-1 block min-h-11 rounded-xl border border-slate-300 px-2 text-sm">
          {MANUAL_CONSENT_SOURCES.map(value => <option key={value} value={value}>{CONSENT_SOURCE_LABEL[value]}</option>)}
        </select>
      </label>
      <button type="button" onClick={() => void submit()} disabled={busy} className="min-h-11 rounded-xl bg-navy-900 px-4 text-sm font-bold text-white disabled:opacity-50">تسجيل الموافقة</button>
      {message ? <p role={message.ok ? "status" : "alert"} className={`w-full text-xs ${message.ok ? "text-emerald-700" : "text-red-700"}`}>{message.text}</p> : null}
    </div>
  );
}

const EDIT_FIELDS = [
  ["fullName", "الاسم الكامل", false], ["phone", "الجوال", true], ["altPhone", "رقم بديل", true], ["address", "العنوان", false],
  ["guardianName", "وليّ الأمر", false], ["guardianPhone", "جوال وليّ الأمر", true], ["nationalId", "رقم الهوية", true], ["email", "البريد", true],
] as const;
const CARE_EDIT_FIELDS = [["medicalAlert", "التنبيه الطبي"], ["note", "ملاحظة"]] as const;

/**
 * تعديل بيانات المريض: تُرسل الحقول التي تغيّرت فقط. الحقول السريرية تظهر لمن يرى
 * الملخص العلاجي وحده، والخادم يرفض أي حقل خارج صلاحية الحساب ويسمّيه.
 */
function PatientEditForm({ patient, care, patientId, onCancel, onSaved }: {
  patient: CorePatient; care: boolean; patientId: string; onCancel: () => void; onSaved: (saved: Partial<CorePatient>) => void;
}) {
  const uid = useId();
  const fields = [...EDIT_FIELDS.map(([key, label, ltr]) => [key, label, ltr] as const), ...(care ? CARE_EDIT_FIELDS.map(([key, label]) => [key, label, false] as const) : [])];
  const initial = Object.fromEntries(fields.map(([key]) => [key, String((patient as unknown as Record<string, unknown>)[key] ?? "")]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== initial[key]));
  async function save() {
    if (Object.keys(changed).length === 0) { onCancel(); return; }
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changed),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setError(payload?.message ?? "تعذّر حفظ التعديل."); return; }
      onSaved(payload as Partial<CorePatient>);
    } catch { setError("تعذّر الاتصال بالخادم. لم يُعتبر التعديل محفوظًا."); }
    finally { setBusy(false); }
  }
  return (
    <section aria-labelledby={`${uid}-title`} className="rounded-2xl border border-navy-200 bg-white p-4" data-testid="patient-edit-form">
      <h2 id={`${uid}-title`} className="mb-2 text-sm font-bold text-navy-900">تعديل بيانات المريض</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        {fields.map(([key, label, ltr]) => (
          <label key={key} htmlFor={`${uid}-${key}`} className="text-xs font-bold text-navy-900">{label}
            <input id={`${uid}-${key}`} value={values[key]} dir={ltr ? "ltr" : undefined} disabled={busy}
              onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))}
              className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 px-2 text-sm" />
          </label>
        ))}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void save()} disabled={busy} className="min-h-11 rounded-xl bg-navy-900 px-4 text-sm font-bold text-white disabled:opacity-50">حفظ التعديل</button>
        <button type="button" onClick={onCancel} disabled={busy} className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-navy-900">إلغاء</button>
      </div>
    </section>
  );
}

interface TimelineView { events: { key: string; kind: TimelineKind; at: string; title: string; detail: string | null }[] }

/** الخط الزمني: الخادم يحذف أحداث المجموعات غير المسقطة كليًّا (لا إخفاء مبالغ فقط). */
function TimelinePanel({ patientId }: { patientId: string }) {
  const timeline = usePatientSection<TimelineView>(`/api/patients/${encodeURIComponent(patientId)}/timeline?limit=30`);
  return (
    <section aria-labelledby="canonical-patient-timeline" className="rounded-2xl border border-slate-200 bg-white p-4">
      <h2 id="canonical-patient-timeline" className="mb-2 text-sm font-bold text-navy-900">الخط الزمني</h2>
      {timeline.error ? <p role="alert" className="text-sm text-red-700">{timeline.error}</p> : !timeline.data ? <p className="text-sm text-slate-500">جارٍ التحميل…</p>
        : timeline.data.events.length === 0 ? <p className="text-sm text-slate-500">لا أحداث ضمن ما تملك عرضه.</p> : (
          <ol className="space-y-2 text-sm">
            {timeline.data.events.map(event => (
              <li key={event.key} className="rounded-xl border border-slate-100 px-3 py-2">
                <span className="text-xs font-bold text-slate-500">{TIMELINE_KIND_LABEL[event.kind] ?? event.kind} • {new Date(event.at).toLocaleDateString("ar-YE-u-nu-latn")}</span>
                <span className="block font-semibold text-slate-800 [overflow-wrap:anywhere]">{event.title}</span>
                {event.detail ? <span className="block text-xs text-slate-600 [overflow-wrap:anywhere]">{event.detail}</span> : null}
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}


interface PlannedVisitItem {
  id: number; title: string; planTitle: string | null; sequence: number; durationMinutes: number; doctorName: string | null;
  status: "planned" | "scheduled" | "in_progress" | "completed" | "cancelled"; appointmentId: number | null;
  appointmentDate: string | null; appointmentTime: string | null; durationWarning?: string | null;
  appointmentStatus?: string | null; canRebook?: boolean; rebookBlockedReason?: string | null; rebookGeneration?: string;
}
const PLANNED_STATUS_LABEL: Record<PlannedVisitItem["status"], string> = { planned: "لم تُحجز", scheduled: "محجوزة", in_progress: "قائمة", completed: "منجزة", cancelled: "ملغاة" };

/**
 * الجلسات المخطَّطة من خطة العلاج (M2 slice 22): تُقرأ من ملخص سير العمل الموحّد، وما لم
 * يُحجز منها يُحجز بتاريخٍ ووقت فقط عبر محرّك السعة نفسه على طبيب الحالة المسؤول — يُقرأ
 * سياقه من الخادم لحظة الحجز ولا يُخمَّن. يظهر الحجز لمن يملك appointments.create.
 */
function PlannedVisitsPanel({ patientId, canBook }: { patientId: string; canBook: boolean }) {
  const uid = useId();
  const [version, setVersion] = useState(0);
  const { data, error } = usePatientSection<{ plannedVisits?: PlannedVisitItem[] }>(`/api/patients/${encodeURIComponent(patientId)}/workflow?v=${version}`);
  const [openId, setOpenId] = useState<number | null>(null);
  const [date, setDate] = useState(clinicDateString(new Date(), CLINIC_ZONE_FALLBACK));
  const [time, setTime] = useState("10:00");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [reason, setReason] = useState("");
  /* The engine's nearby-appointment warning: a second, explicit click resends with its token. */
  const [nearby, setNearby] = useState<{ visitId: number; mode: "book" | "rebook"; token: string } | null>(null);
  /* One request id per rebooking attempt: a retry after a lost reply sends the SAME id,
     so the server replays the first result instead of booking twice. */
  const attempt = useRef<{ visitId: number; body: string } | null>(null);
  const visits = (data?.plannedVisits ?? []).filter(visit => visit.status !== "completed" && visit.status !== "cancelled");

  async function rebook(visit: PlannedVisitItem, confirmationToken?: string) {
    if (!visit.appointmentId || !visit.rebookGeneration) return;
    setBusy(true); setMessage(null);
    try {
      if (attempt.current?.visitId !== visit.id) {
        const contextResponse = await fetch(`/api/patients/${encodeURIComponent(patientId)}/return-booking-context?kind=planned_visit&sourceId=${visit.id}`, { cache: "no-store" });
        const context = await contextResponse.json().catch(() => null);
        if (!contextResponse.ok || typeof context?.fingerprint !== "string") { setMessage({ ok: false, text: context?.message ?? "تعذّر التحقق من الطبيب المسؤول عن الحالة." }); return; }
        attempt.current = { visitId: visit.id, body: JSON.stringify({
          expectedAppointmentId: visit.appointmentId, expectedGeneration: visit.rebookGeneration, date, time,
          reason: reason.trim(), requestId: crypto.randomUUID(), returnBookingFingerprint: context.fingerprint,
        }) };
      }
      // The confirmation is not part of the intent: the same request id stays valid.
      const body = confirmationToken ? JSON.stringify({ ...JSON.parse(attempt.current.body), nearbyAppointmentConfirmation: confirmationToken }) : attempt.current.body;
      const response = await fetch(`/api/planned-visits/${visit.id}/rebook`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (payload?.conflict?.kind === "nearby_patient_appointments" && typeof payload.conflict.confirmationToken === "string") {
          setNearby({ visitId: visit.id, mode: "rebook", token: payload.conflict.confirmationToken });
        } else attempt.current = null;
        const reasons: string[] = Array.isArray(payload?.conflict?.reasons) ? payload.conflict.reasons : [];
        setMessage({ ok: false, text: [payload?.message ?? "تعذّر إعادة الحجز.", ...reasons].filter(Boolean).join(" — ") });
        return;
      }
      attempt.current = null;
      setOpenId(null); setReason(""); setNearby(null);
      setMessage({ ok: true, text: payload?.replayed ? "أُعيد حجز الجلسة سابقًا بهذا الطلب — لم يُنشأ موعد آخر." : `أُعيد حجز الجلسة ${date} الساعة ${time}.` });
      setVersion(current => current + 1);
    } catch { setMessage({ ok: false, text: "انقطع الرد وقد يكون الحجز قد تم. أعد المحاولة نفسها — لن يُنشأ موعد مكرر." }); }
    finally { setBusy(false); }
  }

  async function book(visit: PlannedVisitItem, confirmationToken?: string) {
    if (!confirmationToken && visit.durationWarning && !window.confirm(`${visit.durationWarning}\nالمدة الأصلية: ${visit.durationMinutes} دقيقة. هل راجعتها وتريد الحجز بهذه المدة؟`)) return;
    setBusy(true); setMessage(null);
    try {
      // The responsible doctor is read from the server at booking time, never guessed.
      const contextResponse = await fetch(`/api/patients/${encodeURIComponent(patientId)}/return-booking-context?kind=planned_visit&sourceId=${visit.id}`, { cache: "no-store" });
      const context = await contextResponse.json().catch(() => null);
      if (!contextResponse.ok || typeof context?.fingerprint !== "string") { setMessage({ ok: false, text: context?.message ?? "تعذّر التحقق من الطبيب المسؤول عن الحالة." }); return; }
      const response = await fetch(`/api/planned-visits/${visit.id}/schedule`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, time, returnBookingFingerprint: context.fingerprint, ...(confirmationToken ? { nearbyAppointmentConfirmation: confirmationToken } : {}) }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        if (payload?.kind === "nearby_patient_appointments" && typeof payload.confirmationToken === "string") setNearby({ visitId: visit.id, mode: "book", token: payload.confirmationToken });
        const reasons: string[] = Array.isArray(payload?.reasons) ? payload.reasons : [];
        setMessage({ ok: false, text: [payload?.message ?? "تعذّر حجز الجلسة.", ...reasons, payload?.suggestionMessage].filter(Boolean).join(" — ") });
        return;
      }
      setOpenId(null); setNearby(null);
      setMessage({ ok: true, text: `حُجزت الجلسة ${date} الساعة ${time}${typeof payload?.doctorName === "string" ? ` — الطبيب: ${payload.doctorName}` : ""}.` });
      setVersion(current => current + 1);
    } catch { setMessage({ ok: false, text: "تعذّر الاتصال بالخادم. لم يُعتبر الحجز تامًّا؛ حدّث الملف قبل إعادة المحاولة." }); }
    finally { setBusy(false); }
  }

  const nearbyTarget = nearby ? visits.find(visit => visit.id === nearby.visitId) : null;
  const confirmNearby = () => {
    if (!nearby || !nearbyTarget) return;
    if (nearby.mode === "book") void book(nearbyTarget, nearby.token);
    else void rebook(nearbyTarget, nearby.token);
  };
  const field = "mt-1 block min-h-11 w-full rounded-xl border border-slate-300 px-2 text-sm";
  return (
    <section aria-labelledby={`${uid}-title`} className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="planned-visits">
      <h2 id={`${uid}-title`} className="mb-2 text-sm font-bold text-navy-900">الجلسات المخطَّطة</h2>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      {data && visits.length === 0 ? <p className="text-sm text-slate-500">لا جلسات مخطَّطة مفتوحة.</p> : null}
      <ul className="divide-y divide-slate-100 text-sm">
        {visits.map(visit => (
          <li key={visit.id} className="py-2" data-planned-visit={visit.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">{visit.title}{visit.planTitle ? <span className="text-xs text-slate-500"> — {visit.planTitle}</span> : null}</span>
              <span className="rounded-lg bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">
                {PLANNED_STATUS_LABEL[visit.status]}{visit.appointmentDate ? ` · ${visit.appointmentDate} ${visit.appointmentTime ?? ""}` : ""}{visit.appointmentStatus === "no_show" || visit.appointmentStatus === "cancelled" ? ` · ${STATUS_LABEL[visit.appointmentStatus]}` : ""}
              </span>
            </div>
            <p className="text-xs text-slate-600">{visit.durationMinutes} دقيقة{visit.doctorName ? ` · ${visit.doctorName}` : ""}</p>
            {visit.canRebook ? (
              openId === visit.id ? (
                <div className="mt-2 flex max-w-full flex-wrap items-end gap-2">
                  <label htmlFor={`${uid}-${visit.id}-rdate`} className="text-xs font-bold text-navy-900">التاريخ
                    <input id={`${uid}-${visit.id}-rdate`} type="date" dir="ltr" value={date} disabled={busy} onChange={event => { attempt.current = null; setDate(event.target.value); }} className={field} />
                  </label>
                  <label htmlFor={`${uid}-${visit.id}-rtime`} className="text-xs font-bold text-navy-900">الوقت
                    <input id={`${uid}-${visit.id}-rtime`} type="time" dir="ltr" value={time} disabled={busy} onChange={event => { attempt.current = null; setTime(event.target.value); }} className={field} />
                  </label>
                  <label htmlFor={`${uid}-${visit.id}-reason`} className="text-xs font-bold text-navy-900">سبب إعادة الحجز
                    <input id={`${uid}-${visit.id}-reason`} value={reason} disabled={busy} onChange={event => { attempt.current = null; setReason(event.target.value); }} className={field} />
                  </label>
                  <button type="button" disabled={busy || reason.trim().length < 3} onClick={() => void rebook(visit)} className="min-h-11 rounded-xl bg-navy-900 px-4 text-xs font-bold text-white disabled:opacity-50">أعد الحجز</button>
                </div>
              ) : (
                <button type="button" onClick={() => { setOpenId(visit.id); setMessage(null); attempt.current = null; }} className="mt-2 min-h-11 rounded-xl border border-navy-200 px-3 text-xs font-bold text-navy-800">أعد حجز الجلسة</button>
              )
            ) : visit.rebookBlockedReason && (visit.appointmentStatus === "no_show" || visit.appointmentStatus === "cancelled") ? (
              <p className="mt-1 text-xs text-amber-800">{visit.rebookBlockedReason}</p>
            ) : null}
            {canBook && visit.status === "planned" && !visit.appointmentId ? (
              openId === visit.id ? (
                <div className="mt-2 flex max-w-full flex-wrap items-end gap-2">
                  <label htmlFor={`${uid}-${visit.id}-date`} className="text-xs font-bold text-navy-900">التاريخ
                    <input id={`${uid}-${visit.id}-date`} type="date" dir="ltr" value={date} disabled={busy} onChange={event => setDate(event.target.value)} className={field} />
                  </label>
                  <label htmlFor={`${uid}-${visit.id}-time`} className="text-xs font-bold text-navy-900">الوقت
                    <input id={`${uid}-${visit.id}-time`} type="time" dir="ltr" value={time} disabled={busy} onChange={event => setTime(event.target.value)} className={field} />
                  </label>
                  <button type="button" disabled={busy} onClick={() => void book(visit)} className="min-h-11 rounded-xl bg-navy-900 px-4 text-xs font-bold text-white disabled:opacity-50">احجز الجلسة</button>
                </div>
              ) : (
                <button type="button" onClick={() => { setOpenId(visit.id); setMessage(null); }} className="mt-2 min-h-11 rounded-xl border border-navy-200 px-3 text-xs font-bold text-navy-800">حدّد موعد الجلسة</button>
              )
            ) : null}
          </li>
        ))}
      </ul>
      {message ? <p role={message.ok ? "status" : "alert"} className={`mt-2 text-sm ${message.ok ? "text-emerald-700" : "text-red-700"}`}>{message.text}</p> : null}
      {nearbyTarget ? (
        <button type="button" disabled={busy} onClick={confirmNearby}
          className="mt-2 min-h-11 rounded-xl border border-amber-400 bg-amber-50 px-3 text-xs font-bold text-amber-900">تأكيد الحجز رغم ذلك</button>
      ) : null}
    </section>
  );
}
