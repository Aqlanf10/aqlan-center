"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Lock, Save, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";

interface NumberingPayload {
  lineage: string;
  generation: string;
  activePrefix: string;
  configuredStart: string;
  allocatedThrough: string;
  historicalThrough: string;
  pendingNext: string;
  nextPreview: string;
  legacyPreservedCount: number;
  revision: string;
  canConfigure: boolean;
  message?: string;
}

export default function PatientNumberingSettingsPage() {
  const [state, setState] = useState<NumberingPayload | null>(null);
  const [prefix, setPrefix] = useState("P");
  const [nextNumber, setNextNumber] = useState("7000");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadState = useCallback(async (queryPrefix?: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs = queryPrefix ? `?prefix=${encodeURIComponent(queryPrefix)}` : "";
      const res = await fetch(`/api/settings/patient-numbering${qs}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as NumberingPayload;
      if (!res.ok) {
        setError(data.message ?? "تعذّر تحميل حالة الترقيم.");
        return;
      }
      setState(data);
      if (!queryPrefix) {
        setPrefix(data.activePrefix);
        setNextNumber(data.pendingNext);
      }
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!state?.canConfigure || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const cleanPrefix = prefix.trim().toUpperCase();
      // Refresh preview revision for the selected prefix right before committing
      const previewRes = await fetch(
        `/api/settings/patient-numbering?prefix=${encodeURIComponent(cleanPrefix)}`,
        { cache: "no-store" },
      );
      const previewData = (await previewRes.json().catch(() => ({}))) as NumberingPayload;
      if (!previewRes.ok) {
        setError(previewData.message ?? "تعذّر تحديث المعاينة قبل الحفظ.");
        return;
      }

      const res = await fetch("/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: cleanPrefix,
          next: nextNumber.trim(),
          expectedRevision: previewData.revision,
          reason: reason.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as NumberingPayload;
      if (!res.ok) {
        setError(data.message ?? "تعذّر حفظ إعداد الترقيم.");
        return;
      }
      setState(data);
      setPrefix(data.activePrefix);
      setNextNumber(data.pendingNext);
      setReason("");
      setNotice(`تم اعتماد خطة الترقيم بنجاح. الرقم القادم: ${data.nextPreview}`);
    } catch {
      setError("تعذّر حفظ إعداد الترقيم.");
    } finally {
      setSaving(false);
    }
  };

  const formattedPreview =
    /^[A-Z]{1,6}$/.test(prefix.trim().toUpperCase()) && /^[1-9][0-9]{0,17}$/.test(nextNumber.trim())
      ? `${prefix.trim().toUpperCase()}-${nextNumber.trim().padStart(5, "0")}`
      : "—";

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6" dir="rtl">
      <div className="mb-4">
        <Link
          href="/settings"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowRight className="h-4 w-4" />
          <span>العودة إلى الإعدادات</span>
        </Link>
      </div>

      <PageHeader
        title="ترقيم ملفات المرضى والأرشفة"
        subtitle="ضبط البادئة ورقم البداية للملفات الجديدة فقط مع حفظ جميع الأرقام التاريخية وحماية أعلى رقم خارج النسخ الاحتياطية."
      />

      {loading ? (
        <div className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          جارٍ تحميل حالة الترقيم والأرشفة...
        </div>
      ) : error && !state ? (
        <div role="alert" className="mt-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          {error}
        </div>
      ) : state ? (
        <div className="mt-6 space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">الحالة الحالية للعداد المحمي</h2>
                <p className="mt-1 text-xs text-slate-500">
                  يُحفظ أعلى رقم مُصدر في سجل شاهد مستقل خارج قاعدة البيانات لمنع تكرار الأرقام بعد استعادة أي نسخة أقدم.
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                {state.canConfigure ? (
                  <>
                    <ShieldCheck className="h-4 w-4 text-emerald-600" />
                    <span>صلاحية المالك المستقل مفعّلة</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-4 w-4 text-amber-600" />
                    <span>للعرض فقط — التعديل محصور بالمالك المستقل</span>
                  </>
                )}
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">البادئة المعتمدة</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                  {state.activePrefix}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">الرقم القادم للإصدار</dt>
                <dd
                  data-testid="numbering-next-preview"
                  className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700"
                >
                  {state.nextPreview}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">أعلى رقم محجوز/مُصدر</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                  {state.allocatedThrough}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <dt className="text-xs text-slate-500">أرقام تاريخية محفوظة</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                  {state.legacyPreservedCount}
                </dd>
              </div>
            </dl>
          </section>

          <form onSubmit={handleSave} className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">ضبط البادئة ورقم البداية (للملفات الجديدة فقط)</h2>
            <p className="text-xs text-slate-600">
              الأرقام السابقة في الأرشيف تبقى كما هي دون إعادة ترقيم. لا يقبل النظام خفض العداد إلى رقم سبق صرفه لنفس البادئة.
            </p>

            {error ? (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900">
                {error}
              </div>
            ) : null}
            {notice ? (
              <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                {notice}
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">البادئة (1–6 أحرف لاتينية)</span>
                <input
                  type="text"
                  dir="ltr"
                  maxLength={6}
                  disabled={!state.canConfigure || saving}
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 disabled:bg-slate-100"
                  placeholder="P"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">رقم البداية للملف القادم</span>
                <input
                  type="text"
                  dir="ltr"
                  inputMode="numeric"
                  disabled={!state.canConfigure || saving}
                  value={nextNumber}
                  onChange={(e) => setNextNumber(e.target.value.replace(/[^0-9]/g, ""))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 disabled:bg-slate-100"
                  placeholder="7000"
                />
              </label>

              <div className="space-y-1">
                <span className="block text-xs font-medium text-slate-700">معاينة الرقم القادم</span>
                <div className="flex h-[38px] items-center rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-sm font-semibold tabular-nums text-slate-900" dir="ltr">
                  {formattedPreview}
                </div>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">سبب التعديل (يُسجّل في سجل التدقيق)</span>
              <input
                type="text"
                disabled={!state.canConfigure || saving}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100"
                placeholder="مثال: اعتماد ترقيم الأرشفة الجديد ابتداءً من 7000"
              />
            </label>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => void loadState("P")}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                تحديث الحالة
              </button>
              <button
                type="submit"
                disabled={!state.canConfigure || saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Save className="h-4 w-4" />
                <span>{saving ? "جارٍ الحفظ..." : "اعتماد خطة الترقيم"}</span>
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </main>
  );
}
