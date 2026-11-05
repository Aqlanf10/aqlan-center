"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KIND_LABEL, formatBytes, type DocumentKind } from "@/lib/storage";
import { friendlyDateLong } from "@/lib/reminders";
import { clinicDateString } from "@/lib/schedule";
import { useSession } from "./SessionProvider";
import { isAdmin } from "@/lib/roles";
import { CephTracer } from "./CephTracer";
import { useClinicTimeZone } from "@/components/SettingsProvider";
import { Icon } from "@/components/Icon";

interface PatientDocument {
  id: number;
  visitId: number | null;
  kind: DocumentKind;
  title: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  note: string | null;
  takenOn: string | null;
  uploadedBy: string;
  uploadedAt: string;
  removedAt: string | null;
  removedBy: string | null;
  removedNote: string | null;
}

type DocumentMode = "all" | "imaging" | "documents";
type FilterKind = "all" | DocumentKind;

const KINDS = Object.keys(KIND_LABEL) as DocumentKind[];
const IMAGING_KINDS: DocumentKind[] = ["xray", "photo"];
const DOCUMENT_KINDS: DocumentKind[] = ["report", "consent", "other"];

function modeKinds(mode: DocumentMode): DocumentKind[] {
  return mode === "imaging" ? IMAGING_KINDS : mode === "documents" ? DOCUMENT_KINDS : KINDS;
}

export function PatientDocuments({
  patientId,
  mode = "all",
}: {
  patientId: number;
  mode?: DocumentMode;
}) {
  const session = useSession();
  const admin = isAdmin(session?.role);
  const clinicZone = useClinicTimeZone();
  const today = clinicDateString(new Date(), clinicZone);

  const [documents, setDocuments] = useState<PatientDocument[]>([]);
  const [ready, setReady] = useState(true);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<PatientDocument | null>(null);
  const [tracing, setTracing] = useState<PatientDocument | null>(null);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const canTrace = admin || session?.role === "doctor";

  const allowedKinds = useMemo(() => modeKinds(mode), [mode]);
  const defaultKind = allowedKinds[0] ?? "other";
  const [kind, setKind] = useState<DocumentKind>(defaultKind);
  const [title, setTitle] = useState("");
  const [takenOn, setTakenOn] = useState(today);
  const [picked, setPicked] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!allowedKinds.includes(kind)) setKind(defaultKind);
    setFilter("all");
    setCompareIds([]);
  }, [allowedKinds, defaultKind, kind]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/patients/${patientId}/documents`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      setDocuments(payload.documents as PatientDocument[]);
      setReady(Boolean(payload.storageReady));
      setStorageMessage(payload.storageMessage ?? null);
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => {
    return documents
      .filter((document) => allowedKinds.includes(document.kind))
      .filter((document) => filter === "all" || document.kind === filter)
      .sort((a, b) => {
        const aDate = a.takenOn ?? a.uploadedAt;
        const bDate = b.takenOn ?? b.uploadedAt;
        return bDate.localeCompare(aDate);
      });
  }, [documents, allowedKinds, filter]);

  const activeImages = useMemo(
    () => visible.filter((document) => document.isImage && !document.removedAt),
    [visible],
  );

  const compared = useMemo(
    () => compareIds
      .map((id) => documents.find((document) => document.id === id))
      .filter(Boolean) as PatientDocument[],
    [compareIds, documents],
  );

  const upload = async (event: React.FormEvent) => {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("kind", kind);
      form.set("title", title.trim() || file.name);
      form.set("takenOn", takenOn);
      const response = await fetch(`/api/patients/${patientId}/documents`, { method: "POST", body: form });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setError(payload?.message ?? "تعذّر الرفع."); return; }
      setTitle("");
      setPicked(null);
      if (fileInput.current) fileInput.current.value = "";
      await load();
    } catch {
      setError("تعذّر الاتصال بالخادم.");
    } finally {
      setBusy(false);
    }
  };

  const hide = async (document: PatientDocument) => {
    const note = window.prompt(`سبب إخفاء «${document.title}»؟`);
    if (!note?.trim()) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/documents/${document.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setError(payload?.message ?? "تعذّر الإخفاء."); return; }
      setCompareIds((ids) => ids.filter((id) => id !== document.id));
      await load();
    } finally {
      setBusy(false);
    }
  };

  const toggleCompare = (id: number) => {
    setCompareIds((current) => {
      if (current.includes(id)) return current.filter((one) => one !== id);
      if (current.length >= 2) return [current[1], id];
      return [...current, id];
    });
  };

  const heading = mode === "imaging"
    ? "معرض الصور والأشعة"
    : mode === "documents"
      ? "مركز المستندات"
      : "الملفات والتصوير";

  const subtitle = mode === "imaging"
    ? "Panoramic · Ceph · Clinical Photos · Compare"
    : mode === "documents"
      ? "Reports · Consents · PDFs"
      : "Imaging · Photos · Reports · Consents";

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-black text-sky-700">{mode === "documents" ? "DOCUMENT CENTER" : "GALLERY 2.0"}</p>
          <h2 className="mt-1 text-sm font-black text-slate-950">{heading}</h2>
          <p className="mt-1 text-[9px] font-semibold text-slate-400">{subtitle}</p>
        </div>
        {activeImages.length >= 2 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-3 py-2 text-[9px] font-black text-slate-500">
            للمقارنة اختر صورتين · {compareIds.length}/2
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mb-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p>
      ) : null}

      {!ready && storageMessage ? (
        <div className="mb-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3">
          {storageMessage.split("\n").map((line, index) => (
            <p key={index} className={index === 0 ? "mb-1 text-xs font-black text-amber-900" : "text-[10px] leading-5 text-amber-800"}>
              {line}
            </p>
          ))}
        </div>
      ) : null}

      <form onSubmit={upload} className="mb-4 rounded-[22px] border border-slate-200 bg-white p-4 shadow-[0_10px_35px_rgba(15,23,42,.035)]">
        <div className="grid gap-2 sm:grid-cols-[150px_1fr_150px]">
          <label>
            <span className="mb-1 block text-[9px] font-black text-slate-500">النوع</span>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as DocumentKind)}
              aria-label="نوع المستند"
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-[10px] font-bold outline-none focus:border-sky-300 focus:bg-white"
            >
              {allowedKinds.map((value) => <option key={value} value={value}>{KIND_LABEL[value]}</option>)}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-[9px] font-black text-slate-500">الوصف</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={mode === "imaging" ? "مثال: بانورامي قبل العلاج" : "مثال: موافقة علاج موقّعة"}
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-[10px] font-semibold outline-none focus:border-sky-300 focus:bg-white"
            />
          </label>
          <label>
            <span className="mb-1 block text-[9px] font-black text-slate-500">التاريخ</span>
            <input
              type="date"
              value={takenOn}
              onChange={(event) => setTakenOn(event.target.value)}
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-[10px] font-bold outline-none focus:border-sky-300 focus:bg-white"
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            id={`document-file-${patientId}-${mode}`}
            aria-label="ملف"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(event) => setPicked(event.target.files?.[0]?.name ?? null)}
            className="sr-only"
          />
          <label
            htmlFor={`document-file-${patientId}-${mode}`}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] font-black text-slate-700"
          >
            <Icon name="plus" className="h-4 w-4" />
            اختر ملفًا
          </label>
          <span className="min-w-[130px] flex-1 truncate text-[9px] font-semibold text-slate-400">
            {picked ?? "لم يُختَر ملف بعد"}
          </span>
          <button
            type="submit"
            disabled={busy || !ready || !picked}
            className="rounded-xl bg-slate-950 px-4 py-2 text-[10px] font-black text-white disabled:opacity-40"
          >
            {busy ? "جارٍ الرفع…" : "رفع وحفظ"}
          </button>
        </div>
      </form>

      <div className="mb-4 flex flex-wrap items-center gap-1.5">
        <button
          onClick={() => setFilter("all")}
          className={`rounded-xl px-3 py-2 text-[9px] font-black ${
            filter === "all" ? "bg-slate-950 text-white" : "border border-slate-200 bg-white text-slate-500"
          }`}
        >
          الكل ({documents.filter((d) => allowedKinds.includes(d.kind)).length})
        </button>
        {allowedKinds.map((value) => {
          const count = documents.filter((document) => document.kind === value).length;
          return (
            <button
              key={value}
              onClick={() => setFilter(value)}
              className={`rounded-xl px-3 py-2 text-[9px] font-black ${
                filter === value ? "bg-slate-950 text-white" : "border border-slate-200 bg-white text-slate-500"
              }`}
            >
              {KIND_LABEL[value]}{count ? ` (${count})` : ""}
            </button>
          );
        })}
        {compareIds.length ? (
          <button
            onClick={() => setCompareIds([])}
            className="mr-auto rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[9px] font-black text-rose-700"
          >
            مسح المقارنة
          </button>
        ) : null}
      </div>

      {compared.length === 2 ? (
        <section className="mb-4 rounded-[24px] border border-sky-200 bg-sky-50/50 p-3">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-black text-sky-700">COMPARE</p>
              <p className="mt-0.5 text-xs font-black text-slate-950">مقارنة صورتين جنبًا إلى جنب</p>
            </div>
            <button onClick={() => setCompareIds([])} className="rounded-xl border border-sky-200 bg-white px-3 py-2 text-[9px] font-black text-sky-700">إغلاق</button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {compared.map((document) => (
              <div key={document.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="grid h-[320px] place-items-center bg-slate-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/documents/${document.id}`} alt={document.title} className="max-h-full max-w-full object-contain" />
                </div>
                <div className="p-3">
                  <p className="text-[11px] font-black text-slate-950">{document.title}</p>
                  <p className="mt-1 text-[9px] font-semibold text-slate-400">
                    {document.takenOn ? friendlyDateLong(document.takenOn) : "بلا تاريخ تصوير"}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {loading && visible.length === 0 ? (
        <p className="rounded-[24px] border border-slate-200 bg-white p-8 text-center text-xs font-semibold text-slate-400">جارٍ التحميل…</p>
      ) : visible.length === 0 ? (
        <div className="rounded-[24px] border border-slate-200 bg-white p-10 text-center">
          <Icon name={mode === "documents" ? "file" : "image"} className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-3 text-xs font-black text-slate-500">لا توجد ملفات في هذه التصفية.</p>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((document) => {
            const selected = compareIds.includes(document.id);
            return (
              <li
                key={document.id}
                className={`overflow-hidden rounded-[22px] border bg-white shadow-[0_10px_35px_rgba(15,23,42,.035)] transition ${
                  document.removedAt ? "border-slate-200 opacity-55" : selected ? "border-sky-400 ring-4 ring-sky-100" : "border-slate-200 hover:border-sky-200"
                }`}
              >
                <button type="button" onClick={() => setViewing(document)} className="block w-full text-right">
                  {document.isImage ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/documents/${document.id}`}
                      alt={document.title}
                      loading="lazy"
                      className="h-44 w-full bg-slate-950 object-contain"
                    />
                  ) : (
                    <div className="grid h-44 w-full place-items-center bg-slate-50 text-slate-400">
                      <Icon name="file" className="h-10 w-10" />
                    </div>
                  )}
                  <div className="p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 truncate text-[11px] font-black text-slate-950">{document.title}</p>
                      <span className="rounded-full bg-slate-100 px-2 py-1 text-[8px] font-black text-slate-500">{KIND_LABEL[document.kind]}</span>
                    </div>
                    <p className="mt-1 text-[9px] font-semibold text-slate-400">
                      {formatBytes(document.sizeBytes)}
                      {document.takenOn ? ` · ${friendlyDateLong(document.takenOn)}` : ""}
                    </p>
                  </div>
                </button>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3 py-2">
                  <a
                    href={`/api/documents/${document.id}?download=1`}
                    className="inline-flex items-center gap-1 text-[9px] font-black text-slate-600"
                  >
                    <Icon name="download" className="h-3.5 w-3.5" />
                    تنزيل
                  </a>
                  {document.isImage && !document.removedAt ? (
                    <button
                      type="button"
                      onClick={() => toggleCompare(document.id)}
                      className={`text-[9px] font-black ${selected ? "text-sky-700" : "text-slate-500"}`}
                    >
                      {selected ? "مختارة للمقارنة" : "قارن"}
                    </button>
                  ) : null}
                  {document.isImage && !document.removedAt && canTrace ? (
                    <button type="button" onClick={() => setTracing(document)} className="text-[9px] font-black text-violet-700">
                      تتبّع سيفالو
                    </button>
                  ) : null}
                  {document.removedAt ? (
                    <span className="mr-auto text-[8px] font-semibold text-slate-400">مخفيّ</span>
                  ) : admin ? (
                    <button
                      type="button"
                      onClick={() => void hide(document)}
                      disabled={busy}
                      className="mr-auto text-[9px] font-black text-slate-400 hover:text-rose-600 disabled:opacity-40"
                    >
                      إخفاء
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {tracing ? (
        <CephTracer documentId={tracing.id} title={tracing.title} canWrite={Boolean(canTrace)} onClose={() => setTracing(null)} />
      ) : null}

      {viewing ? (
        <div
          role="dialog"
          aria-label={viewing.title}
          onClick={() => setViewing(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/88 p-3 backdrop-blur-sm"
        >
          <div
            className="max-h-full w-full max-w-5xl overflow-auto rounded-[24px] bg-white p-3 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-black text-slate-950">{viewing.title}</p>
                <p className="mt-1 text-[9px] font-semibold text-slate-400">
                  {KIND_LABEL[viewing.kind]} · رفعه {viewing.uploadedBy}
                  {viewing.takenOn ? ` · ${friendlyDateLong(viewing.takenOn)}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewing(null)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-black text-slate-600"
              >
                إغلاق
              </button>
            </div>
            {viewing.isImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/documents/${viewing.id}`} alt={viewing.title} className="max-h-[76vh] w-full rounded-2xl bg-slate-950 object-contain" />
            ) : (
              <iframe src={`/api/documents/${viewing.id}`} title={viewing.title} className="h-[76vh] w-full rounded-2xl border border-slate-200" />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
