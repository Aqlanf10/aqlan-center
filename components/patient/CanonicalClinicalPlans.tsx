"use client";
import { formatClinicDate } from "@/lib/clinic-clock";

import { useEffect, useId, useRef, useState } from "react";
import { isCanonicalClinicalPlans, type CanonicalClinicalPlans as PlanFeed, type CanonicalClinicalPlanItem } from "@/lib/canonical-plan-projection";
import { isPlanLayoutSnapshot, type PlanLayoutSnapshot } from "@/lib/plan-layout-policy";
import { PLAN_ITEM_STATUS_LABEL, PLAN_STATUS_LABEL } from "@/lib/plans";
import { CanonicalPlanTemplateCatalog } from "./CanonicalPlanTemplateCatalog";

export function CanonicalClinicalPlans({ patientId }: { patientId: string }) {
  const regionId = useId();
  const [open, setOpen] = useState(false), [refresh, setRefresh] = useState(0);
  const [feed, setFeed] = useState<PlanFeed | null>(null), [error, setError] = useState<string | null>(null);
  const [draft,setDraft] = useState<{planId:number;itemId:number;expected:PlanLayoutSnapshot;visit:string;sessions:string;note:string}|null>(null);
  const editing = useRef(false), pending = useRef(false), mounted=useRef(true);
  const [saving,setSaving] = useState(false), [notice,setNotice] = useState<string|null>(null);
  const closeDraft=()=>{editing.current=false;setDraft(null);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const beginDraft=(planId:number,item:CanonicalClinicalPlanItem)=>{
    if(pending.current||item.layoutEditable!==true)return;
    const expected={plannedVisitNumber:item.plannedVisitNumber,sessionCount:item.sessionCount,note:item.note};
    if(!isPlanLayoutSnapshot(expected))return;
    editing.current=true;setNotice(null);setDraft({planId,itemId:item.id,expected,visit:item.plannedVisitNumber?.toString()??"",sessions:item.sessionCount?.toString()??"",note:item.note??""});
  };
  const submitDraft=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(!draft||pending.current)return;
    const count=(value:string)=>/^[1-9][0-9]*$/.test(value)&&Number(value)<=30;
    if(!count(draft.visit)||!count(draft.sessions)||draft.note.length>300){setNotice("أدخل رقم الزيارة وعدد الجلسات بين 1 و30.");return;}
    pending.current=true;setSaving(true);setNotice(null);
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),10000);
    try {
      const body={itemId:draft.itemId,plannedVisitNumber:Number(draft.visit),sessionCount:Number(draft.sessions),...(draft.note!==(draft.expected.note??"")?{note:draft.note}:{}),expectedLayout:draft.expected};
      const response=await fetch(`/api/plans/${draft.planId}/items`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:controller.signal});
      const payload=await response.json().catch(()=>null);
      if(!mounted.current)return;
      setNotice(response.ok&&payload?.ok===true?"تم حفظ ترتيب البند.":payload?.message??"تعذّر تأكيد الحفظ؛ راجع القيمة المحفوظة قبل المحاولة مجددًا.");
    }catch{if(mounted.current)setNotice("تعذّر تأكيد الحفظ؛ راجع القيمة المحفوظة قبل المحاولة مجددًا. لم يُعَد إرسال الطلب تلقائيًا.");}
    finally{
      clearTimeout(timer);pending.current=false;
      if(mounted.current){setSaving(false);closeDraft();setFeed(null);setRefresh(v=>v+1);}
    }
  };
  useEffect(() => {
    if (!open) return;
    let alive = true, sequence = 0;
    let controller: AbortController | undefined;
    const clear = () => { sequence++; controller?.abort(); setFeed(null); setError(null); };
    const load = async () => {
      // Never erase a typed draft on automatic refresh while visible. A
      // hidden view clears the draft, and every save has live server scope.
      if(editing.current||pending.current)return;
      clear();
      if (document.visibilityState === "hidden") return;
      const request = sequence, current = new AbortController(); controller = current;
      const timeout = setTimeout(() => current.abort(), 8000);
      try {
        const response = await fetch(`/api/patients/${patientId}/plans`, { cache: "no-store", signal: current.signal });
        const payload = await response.json().catch(() => null);
        if (!alive || request !== sequence) return;
        if (!response.ok) throw new Error(payload?.message ?? "تعذّر تحميل الخطط السريرية.");
        if (!isCanonicalClinicalPlans(payload, Number(patientId))) throw new Error("تعذّر التحقق من الخطط السريرية. أعد تحميلها.");
        setFeed(payload);
      } catch (failure) {
        if (alive && request === sequence) setError(failure instanceof Error && failure.name === "Error" ? failure.message : "تعذّر الاتصال بالخادم. أعد تحميل الخطط.");
      } finally { clearTimeout(timeout); }
    };
    const visible = () => { if (document.visibilityState === "hidden") {editing.current=false;setDraft(null);clear();} else void load(); };
    const focus = () => { void load(); };
    void load();
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, 30_000);
    window.addEventListener("focus", focus); document.addEventListener("visibilitychange", visible);
    return () => { alive = false; sequence++; controller?.abort(); clearInterval(timer); window.removeEventListener("focus", focus); document.removeEventListener("visibilitychange", visible); };
  }, [open, patientId, refresh]);

  return <section aria-label="الخطط السريرية" className="max-w-full rounded-2xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-bold text-navy-900">الخطط السريرية</h2>
      <button type="button" disabled={saving} aria-expanded={open} aria-controls={regionId} onClick={() => { if(draft&&!window.confirm("إغلاق المسودة دون حفظ؟"))return;closeDraft();setFeed(null); setError(null); setOpen(value => !value); }}
        className="min-h-11 rounded-xl border border-slate-300 px-3 text-xs font-bold text-navy-800">{open ? "إغلاق الخطط السريرية" : "عرض الخطط السريرية"}</button>
    </div>
    {open ? <div id={regionId} data-testid="canonical-clinical-plans" className="mt-3 space-y-3 [overflow-wrap:anywhere]">
      <CanonicalPlanTemplateCatalog />
      <p className="text-xs text-slate-600">الخطة وبنود العلاج كما سُجلت. هذا العرض السريري لا يتضمن الأسعار أو الأقساط أو التحصيل.</p>
      <button type="button" disabled={saving||draft!==null} onClick={() => { setFeed(null); setError(null); setRefresh(value => value + 1); }}
        className="min-h-11 rounded-xl border border-slate-200 px-3 text-xs font-bold text-navy-800">تحديث الخطط السريرية</button>
      {notice&&<p role="status" data-testid="canonical-plan-layout-notice">{notice}</p>}
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : !feed ? <p role="status">جارٍ تحميل الخطط…</p>
        : feed.plans.length === 0 ? <p>لا توجد خطط مسجلة لهذا المريض.</p>
          : <div className="space-y-3">{feed.plans.map(plan => <article key={plan.id} data-testid="canonical-clinical-plan" className="min-w-0 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-navy-900">{plan.title}</h3><span>{PLAN_STATUS_LABEL[plan.status]}</span></div>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              <div><dt className="text-xs text-slate-500">تاريخ البداية</dt><dd dir="ltr">{plan.startDate}</dd></div>
              <div><dt className="text-xs text-slate-500">تاريخ التسجيل</dt><dd dir="ltr">{formatClinicDate(plan.createdAt, feed.clinicTimeZone)}</dd></div>
            </dl>
            {plan.note ? <p className="mt-2 whitespace-pre-wrap">{plan.note}</p> : null}
            {plan.consentAt ? <div className="mt-2 rounded-lg bg-slate-50 p-2 text-xs"><p>موافقة مسجلة بتاريخ <bdi>{formatClinicDate(plan.consentAt, feed.clinicTimeZone)}</bdi>{plan.consentBy ? ` — ${plan.consentBy}` : ""}</p>
              {plan.consentNote ? <p className="mt-1 whitespace-pre-wrap">{plan.consentNote}</p> : null}</div> : <p className="mt-2 text-xs text-amber-800">لم تُسجّل موافقة على الخطة.</p>}
            {plan.items.length === 0 ? <p className="mt-3 text-xs">لا توجد بنود علاج مسجلة في هذه الخطة.</p>
              : <ul className="mt-3 space-y-2">{plan.items.map(item => <li key={item.id} data-testid="canonical-clinical-plan-item" className="rounded-lg bg-slate-50 p-3">
                <div className="flex flex-wrap justify-between gap-2"><h4 className="font-bold">{item.serviceName}</h4><span className="text-xs">{PLAN_ITEM_STATUS_LABEL[item.status]}</span></div>
                <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
                  <div><dt className="text-slate-500">السن والأسطح</dt><dd>{item.toothCode ?? "غير مسجل"}{item.surfaces ? ` · ${item.surfaces}` : ""}</dd></div>
                  <div><dt className="text-slate-500">الكمية المسجلة</dt><dd>{item.quantity}</dd></div>
                  <div><dt className="text-slate-500">الجلسات المنجزة</dt><dd>{item.sessionsCompleted}</dd></div>
                  <div><dt className="text-slate-500">الجلسات المطلوبة المسجلة</dt><dd>{item.sessionCount ?? "غير مسجلة"}</dd></div>
                  <div><dt className="text-slate-500">رقم الزيارة المخططة</dt><dd>{item.plannedVisitNumber ?? "غير مسجل"}</dd></div>
                  {item.doctorName ? <div><dt className="text-slate-500">طبيب البند</dt><dd>{item.doctorName}</dd></div> : null}
                  {item.category ? <div><dt className="text-slate-500">التصنيف المسجل</dt><dd>{item.category}</dd></div> : null}
                  {item.caseSite ? <div><dt className="text-slate-500">موضع الحالة</dt><dd>{item.caseSite}</dd></div> : null}
                  {item.doneAt ? <div><dt className="text-slate-500">تاريخ الإنجاز المسجل</dt><dd dir="ltr">{formatClinicDate(item.doneAt, feed.clinicTimeZone)}</dd></div> : null}
                </dl>
                {item.note ? <p className="mt-2 whitespace-pre-wrap text-xs">{item.note}</p> : null}
                {item.layoutEditable===true && !draft && <button type="button" disabled={saving} onClick={()=>beginDraft(plan.id,item)} className="mt-2 min-h-11 rounded-lg border bg-white px-3 font-bold text-navy-800">تعديل ترتيب المسودة</button>}
                {draft?.itemId===item.id&&draft.planId===plan.id&&item.layoutEditable===true&&<form onSubmit={submitDraft} data-testid="canonical-plan-layout-editor" className="mt-3 grid gap-2 rounded-lg border bg-white p-3 sm:grid-cols-2">
                  <label className="grid gap-1">رقم الزيارة المخططة<input disabled={saving} type="number" min={1} max={30} required value={draft.visit} onChange={e=>setDraft({...draft,visit:e.target.value})} className="min-h-11 rounded-lg border p-2"/></label>
                  <label className="grid gap-1">عدد الجلسات المطلوبة<input disabled={saving} type="number" min={1} max={30} required value={draft.sessions} onChange={e=>setDraft({...draft,sessions:e.target.value})} className="min-h-11 rounded-lg border p-2"/></label>
                  <label className="grid gap-1 sm:col-span-2">ملاحظة البند<textarea disabled={saving} maxLength={300} value={draft.note} onChange={e=>setDraft({...draft,note:e.target.value})} className="min-h-16 rounded-lg border p-2"/></label>
                  <div className="flex flex-wrap gap-2 sm:col-span-2">
                    <button type="submit" disabled={saving} className="min-h-11 rounded-xl bg-navy-900 px-3 font-bold text-white">حفظ ترتيب المسودة</button>
                    <button type="button" disabled={saving} onClick={closeDraft} className="min-h-11 rounded-xl border px-3">إلغاء التعديل</button>
                  </div>
                </form>}
              </li>)}</ul>}
          </article>)}</div>}
      {feed?.hasMore ? <p role="status" className="text-sm text-amber-800">تظهر أحدث 100 خطة فقط؛ هذه ليست القائمة الكاملة.</p> : null}
    </div> : null}
  </section>;
}
