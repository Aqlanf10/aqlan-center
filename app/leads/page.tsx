"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { PatientPicker, type PatientPick } from "@/components/PatientPicker";

type LeadStatus="new"|"contacted"|"qualified"|"converted"|"discarded";
interface Lead{
  id:number;fullName:string;phone:string|null;source:string|null;interest:string|null;status:LeadStatus;
  note:string|null;nextFollowUp:string|null;patientId:number|null;patientName:string|null;createdByName:string|null;
}

const LABEL:Record<LeadStatus,string>={new:"جديد",contacted:"تم التواصل",qualified:"مهتم / مؤهل",converted:"تحوّل لمريض",discarded:"مغلق"};
const TONE:Record<LeadStatus,string>={new:"bg-sky-50 text-sky-700",contacted:"bg-violet-50 text-violet-700",qualified:"bg-amber-50 text-amber-700",converted:"bg-emerald-50 text-emerald-700",discarded:"bg-slate-100 text-slate-500"};

export default function LeadsPage(){
  const [leads,setLeads]=useState<Lead[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [showNew,setShowNew]=useState(false);
  const [dragging,setDragging]=useState<Lead|null>(null);
  const [convertLead,setConvertLead]=useState<Lead|null>(null);
  const [convertPatient,setConvertPatient]=useState<PatientPick|null>(null);

  const [fullName,setFullName]=useState("");const [phone,setPhone]=useState("");const [source,setSource]=useState("");
  const [interest,setInterest]=useState("");const [note,setNote]=useState("");const [nextFollowUp,setNextFollowUp]=useState("");

  const load=useCallback(async()=>{setLoading(true);try{const r=await fetch("/api/leads",{cache:"no-store"});const p=await r.json();if(!r.ok)throw new Error(p?.message??"تعذّر التحميل.");setLeads(p as Lead[]);setError(null);}catch(e){setError(e instanceof Error?e.message:"تعذّر التحميل.");}finally{setLoading(false);}},[]);
  useEffect(()=>{void load();},[load]);

  const create=async(e:React.FormEvent)=>{e.preventDefault();if(busy||fullName.trim().length<2)return;setBusy(true);setError(null);try{
    const r=await fetch("/api/leads",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({fullName,phone,source,interest,note,nextFollowUp})});
    const p=await r.json().catch(()=>null);if(!r.ok){setError(p?.message??"تعذّر الحفظ.");return;}
    setFullName("");setPhone("");setSource("");setInterest("");setNote("");setNextFollowUp("");setShowNew(false);await load();
  }catch{setError("تعذّر الاتصال بالخادم.");}finally{setBusy(false);}};

  const update=async(lead:Lead,patch:Record<string,unknown>)=>{if(busy)return;setBusy(true);setError(null);try{
    const r=await fetch(`/api/leads/${lead.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(patch)});
    const p=await r.json().catch(()=>null);if(!r.ok){setError(p?.message??"تعذّر التحديث.");return;}
    setLeads(cur=>cur.map(one=>one.id===lead.id?p as Lead:one));
  }catch{setError("تعذّر الاتصال بالخادم.");}finally{setBusy(false);}};

  const counts=useMemo(()=>Object.fromEntries((["new","contacted","qualified","converted","discarded"] as LeadStatus[]).map(s=>[s,leads.filter(l=>l.status===s).length])) as Record<LeadStatus,number>,[leads]);
  const columns=(["new","contacted","qualified","converted","discarded"] as LeadStatus[]);

  return <main className="mx-auto max-w-[1600px] p-3 pb-24 sm:p-5">
    <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
      <div className="flex flex-wrap items-start gap-4">
        <span className="grid h-12 w-12 place-items-center rounded-[18px] bg-slate-950 text-white"><Icon name="user" className="h-5 w-5"/></span>
        <div className="min-w-0 flex-1"><p className="text-[10px] font-black text-sky-700">LEADS / CRM</p><h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">الاستفسارات والعملاء المحتملون</h1>
          <p className="mt-1 text-[10px] font-semibold text-slate-400">من أول استفسار حتى يصبح مريضًا — دون إنشاء ملف سريري قبل وقته.</p></div>
        <button onClick={()=>setShowNew(v=>!v)} className="inline-flex items-center gap-2 rounded-2xl bg-slate-950 px-4 py-2.5 text-[10px] font-black text-white"><Icon name={showNew?"back":"plus"} className="h-4 w-4"/>{showNew?"إغلاق":"استفسار جديد"}</button>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">{columns.map(s=><div key={s} className="rounded-2xl border border-slate-200 bg-slate-50 p-3"><p className="text-[8px] font-black text-slate-400">{LABEL[s]}</p><p className="mt-1 text-lg font-black text-slate-900">{counts[s]}</p></div>)}</div>
    </section>

    {error?<p role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p>:null}

    {showNew?<form onSubmit={create} className="mb-4 rounded-[24px] border border-sky-200 bg-white p-4 shadow-[0_10px_35px_rgba(14,165,233,.05)]">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">الاسم</span><input value={fullName} onChange={e=>setFullName(e.target.value)} autoFocus className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">الجوال</span><input value={phone} onChange={e=>setPhone(e.target.value)} dir="ltr" className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">المصدر</span><input value={source} onChange={e=>setSource(e.target.value)} placeholder="واتساب، إنستغرام، إحالة…" className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">الاهتمام</span><input value={interest} onChange={e=>setInterest(e.target.value)} placeholder="تقويم، زراعة، تجميل…" className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">المتابعة القادمة</span><input type="date" value={nextFollowUp} onChange={e=>setNextFollowUp(e.target.value)} className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">ملاحظة</span><input value={note} onChange={e=>setNote(e.target.value)} className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"/></label>
      </div>
      <button disabled={busy||fullName.trim().length<2} className="mt-3 rounded-2xl bg-slate-950 px-5 py-3 text-xs font-black text-white disabled:opacity-40">حفظ الاستفسار</button>
    </form>:null}

    {convertLead?<section className="mb-4 rounded-[24px] border border-emerald-200 bg-emerald-50/50 p-4">
      <p className="text-xs font-black text-slate-950">تحويل {convertLead.fullName} إلى مريض موجود</p><p className="mt-1 text-[9px] text-slate-500">اختر ملف المريض بعد إنشائه/التأكد منه، ثم نربط الاستفسار به ونغلق مرحلة التحويل.</p>
      <div className="mt-3 max-w-2xl"><PatientPicker value={convertPatient} onChange={setConvertPatient}/></div>
      <div className="mt-3 flex gap-2"><button disabled={!convertPatient||busy} onClick={()=>{if(convertPatient)void update(convertLead,{status:"converted",patientId:convertPatient.id}).then(()=>{setConvertLead(null);setConvertPatient(null);});}}
        className="rounded-xl bg-emerald-600 px-4 py-2 text-[10px] font-black text-white disabled:opacity-40">ربط وتحويل</button>
        <a href="/patients" target="_blank" className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[10px] font-black text-slate-600">إنشاء/البحث عن مريض</a>
        <button onClick={()=>{setConvertLead(null);setConvertPatient(null);}} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[10px] font-black text-slate-600">إلغاء</button></div>
    </section>:null}

    {loading&&leads.length===0?<p className="rounded-[24px] border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">جارٍ التحميل…</p>:
    <div className="overflow-x-auto"><div className="grid min-w-[1180px] grid-cols-5 gap-3">{columns.map(status=>{
      const list=leads.filter(l=>l.status===status);
      return <section key={status} onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect="move";}}
        onDrop={()=>{if(!dragging)return;if(status==="converted"){setConvertLead(dragging);setConvertPatient(null);}else if(dragging.status!==status)void update(dragging,{status});setDragging(null);}}
        className="min-h-[620px] rounded-[24px] border border-slate-200 bg-slate-50/60 p-2">
        <div className="mb-2 flex items-center justify-between rounded-2xl bg-white px-3 py-2.5 shadow-sm"><span className={`rounded-full px-2.5 py-1 text-[9px] font-black ${TONE[status]}`}>{LABEL[status]}</span><span className="text-[9px] font-black text-slate-400">{list.length}</span></div>
        <div className="space-y-2">{list.map(lead=><article key={lead.id} draggable={lead.status!=="converted"} onDragStart={e=>{e.dataTransfer.effectAllowed="move";setDragging(lead);}}
          className="cursor-grab rounded-2xl border border-slate-200 bg-white p-3 shadow-sm active:cursor-grabbing">
          <div className="flex items-start gap-2"><p className="min-w-0 flex-1 text-[11px] font-black text-slate-950">{lead.fullName}</p>{lead.source?<span className="rounded-full bg-slate-100 px-2 py-1 text-[7px] font-black text-slate-500">{lead.source}</span>:null}</div>
          {lead.phone?<a href={`https://wa.me/${lead.phone.replace(/\D/g,"")}`} target="_blank" rel="noopener" className="mt-2 block text-[9px] font-bold text-emerald-700" dir="ltr">{lead.phone}</a>:null}
          {lead.interest?<p className="mt-2 text-[9px] font-black text-slate-600">مهتم بـ: {lead.interest}</p>:null}
          {lead.note?<p className="mt-1 line-clamp-3 text-[8px] leading-4 text-slate-400">{lead.note}</p>:null}
          {lead.nextFollowUp?<p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-[8px] font-black text-amber-700">متابعة: {lead.nextFollowUp}</p>:null}
          {lead.patientId?<a href={`/patients/${lead.patientId}`} className="mt-2 block rounded-lg bg-emerald-50 px-2 py-1.5 text-[8px] font-black text-emerald-700">ملف المريض: {lead.patientName}</a>:null}
          <div className="mt-3 flex flex-wrap gap-1">
            {lead.status==="new"?<button onClick={()=>void update(lead,{status:"contacted"})} className="rounded-lg bg-violet-50 px-2 py-1.5 text-[8px] font-black text-violet-700">تم التواصل</button>:null}
            {lead.status==="contacted"?<button onClick={()=>void update(lead,{status:"qualified"})} className="rounded-lg bg-amber-50 px-2 py-1.5 text-[8px] font-black text-amber-700">مهتم</button>:null}
            {lead.status==="qualified"?<button onClick={()=>{setConvertLead(lead);setConvertPatient(null);}} className="rounded-lg bg-emerald-50 px-2 py-1.5 text-[8px] font-black text-emerald-700">حوّله لمريض</button>:null}
            {lead.status!=="converted"&&lead.status!=="discarded"?<button onClick={()=>void update(lead,{status:"discarded"})} className="rounded-lg bg-slate-100 px-2 py-1.5 text-[8px] font-black text-slate-500">إغلاق</button>:null}
          </div>
        </article>)}</div>
      </section>;
    })}</div></div>}
  </main>;
}
