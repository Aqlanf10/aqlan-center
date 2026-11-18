"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { compareSavedDiagnoses } from "@/lib/ortho-diagnosis-comparison";
import { OrthoDiagnosisComparison } from "./OrthoDiagnosisComparison";
import { friendlyDateLong } from "@/lib/reminders";
import { useSession } from "./SessionProvider";
import { DiagnosisChoiceField } from "./DiagnosisChoiceField";
import { DIAGNOSIS_CHOICE_GROUPS } from "@/lib/diagnosis-choice-options";

interface DiagnosisVersionView {
  id: number;
  version: number;
  content: Record<string, string | null>;
  label: string | null;
  orthoCaseId: number;
  createdBy: string;
  createdAt: string;
}

const READ_TIMEOUT_MS = 15_000;
const readFailure = "تعذّر تحميل تشخيص هذه الحالة. هذا لا يعني عدم وجود تشخيص مسجل.";
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;

/** The case panel must never promote standalone/another case's diagnosis. */
function decodeVersions(payload: unknown, caseId: number): DiagnosisVersionView[] {
  if (!payload || typeof payload !== "object" || !("diagnoses" in payload) || !Array.isArray(payload.diagnoses)) {
    throw new Error(readFailure);
  }
  const ids = new Set<number>();
  for (const row of payload.diagnoses) {
    if (!row || typeof row !== "object" || !positiveId(row.id) || ids.has(row.id)
      || !positiveId(row.version) || row.orthoCaseId !== caseId
      || !row.content || typeof row.content !== "object" || Array.isArray(row.content)
      || Object.values(row.content).some(value => value !== null && typeof value !== "string")
      || (row.label !== null && typeof row.label !== "string") || typeof row.createdBy !== "string"
      || typeof row.createdAt !== "string" || !Number.isFinite(Date.parse(row.createdAt))) throw new Error(readFailure);
    ids.add(row.id);
  }
  return payload.diagnoses as DiagnosisVersionView[];
}

type Owner = { scope: readonly unknown[] };
type Lifetime = { owner: Owner; active: boolean; ready: boolean; readSequence: number; controller: AbortController | null; saving: boolean; timer: ReturnType<typeof setTimeout> | null };
type Writer = { owner: Owner };
type Snapshot = { sequence: number; owner: Owner; status: "loading" | "ready" | "error"; versions: DiagnosisVersionView[] };

type DiagnosisProps = { patientId: number; orthoCaseId: number } & (
  | { readOnly: true; referenceVisitId: number; onError?: (message: string | null) => void }
  | { readOnly?: false; referenceVisitId?: never; onError: (message: string | null) => void }
);

export function PatientDiagnosis({ patientId, orthoCaseId, onError, readOnly = false, referenceVisitId }: DiagnosisProps) {
  const session = useSession();
  const canRead = !!session?.username?.trim() && ["admin", "doctor", "reception", "assistant"].includes(session.role);
  const canWrite = !readOnly && canRead && (session?.role === "doctor" || session?.role === "admin");
  const permissionScope = JSON.stringify(session?.permissions ?? null);
  const owner = useMemo<Owner>(() => ({ scope: [patientId, orthoCaseId, session?.userId, session?.username, session?.role, permissionScope, readOnly, referenceVisitId] }),
    [patientId, orthoCaseId, session?.userId, session?.username, session?.role, permissionScope, readOnly, referenceVisitId]);
  const lifetime = useRef<Lifetime | null>(null);
  const writerRef = useRef<Writer | null>(null);
  const isCurrentOwner = useCallback(() => lifetime.current?.owner === owner && lifetime.current.active, [owner]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [pair, setPair] = useState<{ snapshot: Snapshot; leftId: string; rightId: string } | null>(null);
  const [writer, setWriter] = useState<Writer | null>(null);
  const [savingOwner, setSavingOwner] = useState<Owner | null>(null);
  useLayoutEffect(() => {
    const committed: Lifetime = { owner, active: true, ready: false, readSequence: 0, controller: null, saving: false, timer: null };
    lifetime.current = committed;
    return () => {
      committed.active = false; committed.ready = false; committed.controller?.abort();
      if (committed.timer !== null) clearTimeout(committed.timer);
    };
  }, [owner]);

  const load = useCallback(async () => {
    const committed = lifetime.current;
    if (!committed || committed.owner !== owner || !committed.active) return;
    committed.ready = false;
    committed.controller?.abort();
    if (committed.timer !== null) clearTimeout(committed.timer);
    const controller = new AbortController();
    committed.controller = controller;
    const sequence = ++committed.readSequence;
    const current = () => committed.active && !controller.signal.aborted && committed.readSequence === sequence;
    setPair(null);
    setSnapshot({ sequence, owner, status: "loading", versions: [] });
    const timeout = setTimeout(() => {
      if (!current()) return;
      controller.abort();
      setSnapshot({ sequence, owner, status: "error", versions: [] });
    }, READ_TIMEOUT_MS);
    committed.timer = timeout;
    try {
      if (!canRead || !positiveId(patientId) || !positiveId(orthoCaseId)) throw new Error(readFailure);
      const response = await fetch(`/api/patients/${patientId}/diagnoses?orthoCaseId=${orthoCaseId}`,
        { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(readFailure);
      const versions = decodeVersions(await response.json(), orthoCaseId);
      if (current()) { committed.ready = true; setSnapshot({ sequence, owner, status: "ready", versions }); }
    } catch {
      if (current()) setSnapshot({ sequence, owner, status: "error", versions: [] });
    } finally {
      clearTimeout(timeout);
      if (committed.timer === timeout) committed.timer = null;
    }
  }, [owner, patientId, orthoCaseId, canRead]);
  useEffect(() => { void load(); }, [load]);

  const ready = snapshot?.owner === owner && snapshot.status === "ready";
  const failed = snapshot?.owner === owner && snapshot.status === "error";
  const versions = ready ? snapshot.versions : [];
  const current = versions[0];
  const pairSelection = pair?.snapshot === snapshot ? pair : null;
  const pairCurrent = () => {
    const committed = lifetime.current;
    return committed?.owner === owner && committed.active && committed.ready && snapshot?.owner === owner
      && snapshot.status === "ready" && snapshot.sequence === committed.readSequence;
  };
  const choosePair = (side: "leftId" | "rightId", id: string) => {
    if (!pairCurrent() || !snapshot || id !== "" && !versions.some(entry => String(entry.id) === id)) return;
    setPair(previous => ({ snapshot,
      leftId: previous?.snapshot === snapshot ? previous.leftId : "",
      rightId: previous?.snapshot === snapshot ? previous.rightId : "", [side]: id }));
  };
  const comparison = ready && pairSelection?.leftId && pairSelection.rightId
    ? compareSavedDiagnoses(versions, { orthoCaseId, leftId: Number(pairSelection.leftId), rightId: Number(pairSelection.rightId) }) : null;
  const writing = writer?.owner === owner;
  const saving = savingOwner === owner;

  const openWriter = () => {
    const committed = lifetime.current;
    if (committed?.owner !== owner || !committed.active || !committed.ready || committed.saving) return;
    const next = { owner }; writerRef.current = next; setWriter(next);
  };
  const cancelWriter = () => {
    const committed = lifetime.current;
    if (committed?.owner !== owner || !committed.active || !writer || writerRef.current !== writer || committed.saving) return;
    writerRef.current = null; setWriter(null);
  };

  const save = async (content: Record<string, string>, label: string) => {
    const committed = lifetime.current;
    if (!committed || committed.owner !== owner || !committed.active || !canWrite || !committed.ready
      || !writer || writerRef.current !== writer || writer.owner !== owner || committed.saving) return;
    committed.saving = true;
    setSavingOwner(owner);
    onError?.(null);
    try {
      const response = await fetch(`/api/patients/${patientId}/diagnoses`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, label, orthoCaseId }),
      });
      const payload = await response.json().catch(() => null);
      if (!committed.active) return;
      if (!response.ok) { onError?.(payload?.message ?? "تعذّر الحفظ."); return; }
      writerRef.current = null;
      setWriter(null);
      // The POST has settled. A bounded refresh must not keep the write latch
      // held if an old transport ignores abort after its read deadline.
      void load();
    } catch {
      if (committed.active) onError?.("تعذّر الاتصال بالخادم.");
    } finally {
      committed.saving = false;
      if (committed.active) setSavingOwner(null);
    }
  };

  const lines = (content: Record<string, string | null>): string[] => {
    const names: Record<string, string> = {
      skeletal: "الصنف الهيكلي", dental: "الصنف السني", crowding: "الازدحام",
      overjet: "Overjet", bite: "الإطباق",
    };
    return Object.entries(content).filter(([, value]) => value)
      .map(([key, value]) => key === "note" ? String(value) : `${names[key] ?? key}: ${value}`);
  };

  const entry = (version: DiagnosisVersionView, index: number) => (
    <div key={version.id} data-testid={readOnly && index === 0 ? "ortho-diagnosis-latest-entry" : undefined}
      className={`rounded-xl p-3 break-words ${index === 0 ? "border border-navy-200 bg-navy-50/50" : "bg-slate-50"}`}>
      <p className="mb-1 text-[11px] font-extrabold text-slate-800">
        {readOnly && index === 0 ? "آخر قيد مسجّل" : index === versions.length - 1 ? "أول تشخيص مسجل لهذه الحالة" : "تحديث التشخيص"} · نسخة {version.version}
        {version.label ? ` · ${version.label}` : ""}
        {" · "}{friendlyDateLong(version.createdAt.slice(0, 10))} · {version.createdBy}
      </p>
      <ul className="list-inside list-disc text-xs text-slate-700 space-y-0.5">
        {lines(version.content).map((line) => <li key={line}>{line}</li>)}
      </ul>
    </div>
  );

  return (
    <div data-testid={readOnly ? "ortho-diagnosis-reference" : "patient-diagnosis-panel"}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <h4 className="text-xs font-black text-navy-900 flex items-center gap-1.5">
          <span>📝</span> {readOnly ? "آخر قيد تشخيص مسجّل لهذه الحالة" : "التشخيص السريري لهذه الحالة"} {current ? `(نسخة ${current.version})` : ""}
        </h4>
        <span className="text-[10px] text-slate-500 font-bold">
          {current ? friendlyDateLong(current.createdAt.slice(0, 10)) : ready ? "غير مسجل لهذه الحالة" : ""}
        </span>
      </div>
      <p className="mb-2 text-[10px] text-slate-500">نسخ هذه الحالة فقط؛ أرقام النسخ تتبع سجل المريض الكامل.</p>
      {readOnly ? <p className="mb-2 text-[11px] text-slate-600">مرجع للقراءة فقط. قد يتضمن القيد حقولًا محدّثة فقط، ولا يمثّل بالضرورة تقييمًا كاملًا. تُعرض القيود السابقة منفصلة بلا دمج؛ لا تُنسخ إلى تشخيص اليوم.</p> : null}
      <div className="space-y-2">
        {failed ? (
          <div role="alert" className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
            <p>{readFailure}</p>
            <button type="button" onClick={() => { if (isCurrentOwner()) void load(); }}
              className="mt-2 min-h-11 rounded-lg px-2 font-bold underline">إعادة تحميل التشخيص</button>
          </div>
        ) : !ready ? (
          <p className="text-xs text-slate-400">جارٍ التحميل…</p>
        ) : versions.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 text-center">
            لا تشخيص سريري مسجل لهذه الحالة بعد.
          </p>
        ) : readOnly ? (
          <>
            {entry(current, 0)}
            {versions.length > 1 ? (
              <details key={JSON.stringify(owner.scope)} data-testid="ortho-diagnosis-history" className="rounded-xl border border-slate-200 bg-white p-2">
                <summary className="min-h-11 cursor-pointer py-3 text-xs font-bold text-slate-600">القيود السابقة لهذه الحالة ({versions.length - 1})</summary>
                <div className="mt-2 space-y-2">{versions.slice(1).map((version, index) => entry(version, index + 1))}</div>
              </details>
            ) : null}
          </>
        ) : versions.map(entry)}

        {ready && !readOnly && versions.length > 1 && <section aria-label="مقارنة قيدين محفوظين للتشخيص" className="space-y-3 rounded-xl border border-slate-200 p-3">
          <h5 className="text-sm font-bold">مقارنة قيدين محفوظين للتشخيص</h5>
          <p className="text-xs text-slate-600">اختر القيدين صراحةً؛ ترتيب العرض لا يعني قبل العلاج وبعده. قد يكون كل قيد تحديثًا جزئيًا. لا تُدمج الحقول ولا يُستنتج تحسّن أو تشخيص حالي من الاختلاف.</p>
          <div className="grid gap-3 sm:grid-cols-2">{(["leftId", "rightId"] as const).map((side, index) => <label key={side} className="text-xs font-bold">
            قيد المقارنة {index === 0 ? "الأول" : "الثاني"}
            <select aria-label={`قيد المقارنة ${index === 0 ? "الأول" : "الثاني"}`} className="mt-1 min-h-11 w-full rounded-lg border bg-white px-2"
              value={pairSelection?.[side] ?? ""} onChange={event => choosePair(side, event.target.value)}>
              <option value="">اختر قيدًا محفوظًا…</option>
              {versions.map(entry => <option key={entry.id} value={String(entry.id)}>قيد #{entry.id} · نسخة {entry.version} · {entry.createdAt} · {entry.createdBy}</option>)}
            </select>
          </label>)}</div>
          {comparison?.ok ? <OrthoDiagnosisComparison comparison={comparison} /> : comparison ? <p role="alert" className="text-xs">تعذّرت مقارنة الاختيار؛ اختر قيدين مختلفين من سجل هذه الحالة.</p> : <p className="text-xs">لم يُحدّد قيدان للمقارنة بعد.</p>}
        </section>}
        {canWrite && ready && (!writing ? (
          <button type="button" onClick={openWriter}
            className="w-full rounded-xl border border-navy-800 bg-white py-2 text-xs font-bold text-navy-800 hover:bg-navy-50 transition-colors">
            {current ? "+ تحديث التشخيص (نسخة جديدة — لا يمسح القديم)" : "+ سجّل تشخيص هذه الحالة"}
          </button>
        ) : (
          <DiagnosisForm key={`${patientId}:${orthoCaseId}:${session?.userId}:${session?.username}:${session?.role}`} saving={saving}
            onCancel={cancelWriter} onSave={save} />
        ))}
      </div>
    </div>
  );
}

function DiagnosisForm({ saving, onCancel, onSave }: {
  saving: boolean;
  onCancel: () => void;
  onSave: (content: Record<string, string>, label: string) => void;
}) {
  const [skeletal, setSkeletal] = useState("");
  const [dental, setDental] = useState("");
  const [crowding, setCrowding] = useState("");
  const [overjet, setOverjet] = useState("");
  const [bite, setBite] = useState("");
  const [note, setNote] = useState("");
  const [label, setLabel] = useState("");

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
      <p className="mb-2 text-[11px] text-slate-500">اختر وصفًا بعد التقييم أو اكتب بحرية. البحث وحده لا يغيّر التشخيص؛ لا تُملأ أي قيمة تلقائيًا.</p>
      <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <DiagnosisChoiceField label="الصنف الهيكلي" value={skeletal} onChange={setSkeletal} disabled={saving}
          groups={DIAGNOSIS_CHOICE_GROUPS.skeletal} dir="ltr" />
        <DiagnosisChoiceField label="الصنف السني" value={dental} onChange={setDental} disabled={saving}
          groups={DIAGNOSIS_CHOICE_GROUPS.dental} dir="ltr" />
        <DiagnosisChoiceField label="الازدحام" value={crowding} onChange={setCrowding} disabled={saving}
          groups={DIAGNOSIS_CHOICE_GROUPS.crowding} />
        <label>
          <span className="mb-1 block text-[10px] font-bold text-slate-500">Overjet — البعد الأفقي (مم)</span>
          <input value={overjet} disabled={saving} maxLength={200} onChange={(event) => { if (!saving) setOverjet(event.target.value); }}
            placeholder="القياس بالمليمتر أو وصف عدم القياس" aria-label="البعد الأفقي" dir="ltr"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-mono" />
        </label>
        <DiagnosisChoiceField label="الإطباق" value={bite} onChange={setBite} disabled={saving}
          groups={DIAGNOSIS_CHOICE_GROUPS.bite} />
        <label>
          <span className="mb-1 block text-[10px] font-bold text-slate-500">سبب التحديث</span>
          <input value={label} disabled={saving} maxLength={120} onChange={(event) => { if (!saving) setLabel(event.target.value); }}
            placeholder="بعد ٦ أشهر من العلاج" aria-label="سبب التحديث"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
      </div>
      <label className="mb-2 block">
        <span className="mb-1 block text-[10px] font-bold text-slate-500">ملاحظات حرة</span>
        <textarea value={note} disabled={saving} maxLength={1000} onChange={(event) => { if (!saving) setNote(event.target.value); }} rows={2}
          aria-label="ملاحظات التشخيص"
          className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={saving}
          onClick={() => onSave({ skeletal, dental, crowding, overjet, bite, note }, label)}
          className="flex-1 rounded-xl bg-navy-800 py-2 text-xs font-black text-white disabled:opacity-50 hover:bg-navy-900">
          {saving ? "جارٍ الحفظ…" : "احفظ النسخة الجديدة"}
        </button>
        <button type="button" disabled={saving} onClick={onCancel}
          className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50">
          إلغاء
        </button>
      </div>
    </div>
  );
}

