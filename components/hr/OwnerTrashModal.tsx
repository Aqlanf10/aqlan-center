"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArchiveRestore, CheckCircle2, Eye, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import type {
  OwnerHrTrashBinView,
  OwnerHrTrashEntityKind,
  OwnerHrTrashImpactPreview,
} from "@/lib/owner-hr-trash";

export function OwnerTrashModal({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: () => void;
}) {
  const [bin, setBin] = useState<OwnerHrTrashBinView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [entityKind, setEntityKind] = useState<OwnerHrTrashEntityKind>("hr_contract");
  const [selectedEntityId, setSelectedEntityId] = useState("");
  const [preview, setPreview] = useState<OwnerHrTrashImpactPreview | null>(null);
  const [trashReason, setTrashReason] = useState("");
  const [busyPreview, setBusyPreview] = useState(false);
  const [busyMutation, setBusyMutation] = useState(false);

  const [restoringTrashId, setRestoringTrashId] = useState<string | null>(null);
  const [restoreReason, setRestoreReason] = useState("");
  const [allowExpiredOverride, setAllowExpiredOverride] = useState(false);

  const loadBin = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/owner/hr-trash", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.message ?? "تعذّر تحميل سلة محذوفات المالك.");
      }
      setBin(data as OwnerHrTrashBinView);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تحميل سلة محذوفات المالك.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBin();
  }, [loadBin]);

  async function handlePreview() {
    if (!selectedEntityId || busyPreview) return;
    setBusyPreview(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/owner/hr-trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "preview",
          entityKind,
          entityId: Number(selectedEntityId),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message ?? "تعذّرت معاينة الأثر قبل النقل إلى السلة.");
        return;
      }
      setPreview(data as OwnerHrTrashImpactPreview);
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusyPreview(false);
    }
  }

  async function handleMoveToTrash() {
    if (!preview || !preview.eligible || trashReason.trim().length < 3 || busyMutation) return;
    setBusyMutation(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/owner/hr-trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "trash",
          entityKind: preview.entityKind,
          entityId: preview.entityId,
          reason: trashReason.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message ?? "تعذّر نقل السجل إلى سلة محذوفات المالك.");
        return;
      }
      setNotice(data?.summaryAr ?? "تم نقل السجل إلى سلة محذوفات المالك.");
      setPreview(null);
      setSelectedEntityId("");
      setTrashReason("");
      await loadBin();
      onChanged();
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusyMutation(false);
    }
  }

  async function handleRestore(trashId: string) {
    if (restoreReason.trim().length < 3 || busyMutation) return;
    setBusyMutation(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/owner/hr-trash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "restore",
          trashId,
          reason: restoreReason.trim(),
          allowExpiredOverride,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message ?? "تعذّرت استعادة السجل من سلة المحذوفات.");
        return;
      }
      setNotice(data?.summaryAr ?? "تمت استعادة السجل بمعرّفه الأصلي وروابطه بنجاح.");
      setRestoringTrashId(null);
      setRestoreReason("");
      setAllowExpiredOverride(false);
      await loadBin();
      onChanged();
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusyMutation(false);
    }
  }

  return (
    <Modal
      label="سلة محذوفات المالك والاستعادة (مهلة 30 يومًا)"
      onClose={onClose}
      busy={busyMutation}
      alignTop
    >
      <div className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4 text-xs" dir="rtl" data-testid="owner-hr-trash-modal">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-sm font-black text-navy-950">سلة محذوفات المالك والاستعادة (مهلة 30 يومًا)</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busyMutation}
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            إغلاق
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-amber-950">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              <strong>حوكمة المالك المحمي:</strong> استعادة بنفس المعرّف الأصلي والروابط خلال 30 يومًا، بلا مسح تلقائي؛ العقود المعتمدة والسجلات ذات الأثر المالي/التشغيلي تُوجّه إلى الأرشيف أو إنهاء الخدمة.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadBin()}
            disabled={loading || busyMutation}
            className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-bold text-amber-900 hover:bg-amber-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            تحديث
          </button>
        </div>

        {notice ? (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 font-semibold text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <span>{notice}</span>
          </div>
        ) : null}

        {error ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 font-semibold text-red-800">
            {error}
          </div>
        ) : null}

        {loading ? (
          <p className="py-6 text-center text-slate-500">جارٍ تحميل سلة محذوفات المالك…</p>
        ) : bin ? (
          <>
            {/* Step 1: Impact Preview & Move to Trash */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <h3 className="font-black text-navy-950">
                1) معاينة الأثر قبل نقل مسودة عقد أو ملف غير مرتبط ماليًا إلى السلة
              </h3>
              <div className="grid min-w-0 gap-2.5 sm:grid-cols-3">
                <label className="grid min-w-0 gap-1 font-bold text-slate-700">
                  نوع السجل
                  <select
                    value={entityKind}
                    onChange={(e) => {
                      setEntityKind(e.target.value as OwnerHrTrashEntityKind);
                      setSelectedEntityId("");
                      setPreview(null);
                    }}
                    className="min-h-10 min-w-0 w-full max-w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 font-normal"
                  >
                    <option value="hr_contract">مسودة عقد موارد بشرية</option>
                    <option value="hr_staff">ملف موظف أدخل بالخطأ (قبل التعاقد/الربط)</option>
                  </select>
                </label>

                <label className="grid min-w-0 gap-1 font-bold text-slate-700 sm:col-span-2">
                  اختر السجل بالمعرّف لمعاينة أثره
                  <div className="grid min-w-0 gap-2 lg:grid-cols-[minmax(0,1fr)_auto]">
                    <select
                      value={selectedEntityId}
                      onChange={(e) => {
                        setSelectedEntityId(e.target.value);
                        setPreview(null);
                      }}
                      className="min-h-10 min-w-0 w-full max-w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 font-normal"
                    >
                      <option value="">— اختر السجل بالمعرّف —</option>
                      {entityKind === "hr_contract"
                        ? bin.candidates.draftContracts.map((c) => (
                            <option key={c.id} value={c.id}>
                              عقد #{c.id} ({c.contractNumber}) — {c.title} · {c.staffName} [{c.status}]
                            </option>
                          ))
                        : bin.candidates.staffProfiles.map((st) => (
                            <option key={st.id} value={st.id}>
                              ملف #{st.id} — {st.fullName} ({st.jobTitle || st.department})
                              {st.hasLinkedAccount ? " · مرتبط بحساب" : ""}
                            </option>
                          ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handlePreview()}
                      disabled={!selectedEntityId || busyPreview}
                      className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-navy-900 px-3.5 py-1.5 font-bold text-white hover:bg-navy-800 disabled:opacity-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {busyPreview ? "جارٍ الفحص…" : "معاينة الأثر"}
                    </button>
                  </div>
                </label>
              </div>

              {preview ? (
                <div
                  data-testid="owner-trash-impact-preview"
                  className={`space-y-2.5 rounded-xl border p-3 ${
                    preview.eligible
                      ? "border-blue-200 bg-white"
                      : "border-amber-300 bg-amber-50 text-amber-950"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-black text-navy-950">
                      نتيجة معاينة الأثر للسجل #{preview.entityId}: {preview.entityLabel}
                    </p>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${
                        preview.eligible
                          ? "bg-emerald-100 text-emerald-900"
                          : "bg-amber-200 text-amber-950"
                      }`}
                    >
                      {preview.eligible ? "مؤهل للنقل إلى السلة (30 يومًا)" : "مرفوض — يُوجّه للأرشيف/إنهاء الخدمة"}
                    </span>
                  </div>

                  {!preview.eligible ? (
                    <ul className="space-y-1 text-amber-900">
                      {preview.blockers.map((b) => (
                        <li key={b.code} className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                          <span>{b.message}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="space-y-2.5">
                      <p className="text-slate-600">
                        سيُحفظ المعرّف الأصلي (<code dir="ltr">#{preview.entityId}</code>) وكافة الروابط في سلة المالك لمدة {preview.retentionDays} يومًا دون مسح تلقائي، مع تسجيل العملية في سجل التدقيق.
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          value={trashReason}
                          onChange={(e) => setTrashReason(e.target.value)}
                          placeholder="سبب النقل إلى السلة (3 أحرف على الأقل)..."
                          className="min-h-10 flex-1 rounded-xl border border-slate-300 px-3 py-1.5"
                        />
                        <button
                          type="button"
                          onClick={() => void handleMoveToTrash()}
                          disabled={busyMutation || trashReason.trim().length < 3}
                          className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-red-700 px-4 py-1.5 font-bold text-white hover:bg-red-800 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {busyMutation ? "جارٍ النقل…" : "نقل إلى سلة محذوفات المالك"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </section>

            {/* Step 2: Active Trash Items */}
            <section className="space-y-2.5">
              <h3 className="font-black text-navy-950">
                2) العناصر الموجودة حاليًا في سلة محذوفات المالك ({bin.activeItems.length})
              </h3>
              {bin.activeItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-slate-500">
                  سلة محذوفات المالك فارغة حاليًا.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {bin.activeItems.map((item) => (
                    <div
                      key={item.trashId}
                      data-testid={`owner-trash-item-${item.entityKind}-${item.entityId}`}
                      className="space-y-2 rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-black text-navy-950">
                            [{item.entityKind === "hr_contract" ? "مسودة عقد" : "ملف موظف"}] #{item.entityId} — {item.entityLabel}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-600">
                            السبب: {item.reason} · بواسطة @{item.trashedByUsername}
                          </p>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${
                            item.windowStatus === "expired"
                              ? "bg-amber-100 text-amber-900"
                              : "bg-blue-100 text-blue-900"
                          }`}
                        >
                          {item.windowStatus === "expired"
                            ? "انتهت مهلة 30 يومًا (محفوظ بلا مسح تلقائي)"
                            : `متبقٍ ${item.daysRemaining} يوم للاستعادة`}
                        </span>
                      </div>

                      {restoringTrashId === item.trashId ? (
                        <div className="space-y-2 rounded-lg bg-slate-50 p-2.5">
                          <input
                            value={restoreReason}
                            onChange={(e) => setRestoreReason(e.target.value)}
                            placeholder="سبب الاستعادة لتوثيقه في سجل التدقيق..."
                            className="min-h-9 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                          />
                          {item.windowStatus === "expired" ? (
                            <label className="flex items-center gap-1.5 font-semibold text-amber-900">
                              <input
                                type="checkbox"
                                checked={allowExpiredOverride}
                                onChange={(e) => setAllowExpiredOverride(e.target.checked)}
                              />
                              تأكيد استعادة استثنائية من المالك بعد انقضاء مهلة الـ30 يومًا
                            </label>
                          ) : null}
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setRestoringTrashId(null);
                                setRestoreReason("");
                                setAllowExpiredOverride(false);
                              }}
                              className="min-h-9 rounded-lg border border-slate-300 bg-white px-3 py-1 font-bold text-slate-700"
                            >
                              إلغاء
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRestore(item.trashId)}
                              disabled={
                                busyMutation
                                || restoreReason.trim().length < 3
                                || (item.windowStatus === "expired" && !allowExpiredOverride)
                              }
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-emerald-700 px-3.5 py-1 font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                            >
                              <ArchiveRestore className="h-3.5 w-3.5" />
                              تأكيد الاستعادة بنفس المعرّف #{item.entityId}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setRestoringTrashId(item.trashId);
                              setRestoreReason("");
                              setAllowExpiredOverride(false);
                            }}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1 font-bold text-emerald-900 hover:bg-emerald-100"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                            استعادة السجل (#{item.entityId})
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
