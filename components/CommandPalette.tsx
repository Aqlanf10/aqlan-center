"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon";
import { useSession } from "./SessionProvider";
import { canHandleMoney, isAdmin } from "@/lib/roles";

interface PatientHit {
  id: number;
  patientNumber: string;
  fullName: string;
  phone: string | null;
  medicalAlert?: string | null;
}
interface Command {
  href: string;
  label: string;
  hint: string;
  icon: IconName;
  keywords: string;
  needs?: "money" | "admin" | "frontdesk";
}

const COMMANDS: Command[] = [
  { href:"/",label:"لوحة اليوم",hint:"الانتظار والكراسي",icon:"tooth",keywords:"اليوم تشغيل كراسي انتظار" },
  { href:"/appointments",label:"المواعيد",hint:"Agenda 2.0",icon:"calendar",keywords:"مواعيد حجز اجندا اسبوع كراسي" },
  { href:"/patients",label:"المرضى",hint:"دليل المرضى",icon:"user",keywords:"مرضى ملفات إضافة مريض" },
  { href:"/leads",label:"الاستفسارات",hint:"Leads / CRM",icon:"inbox",keywords:"استفسار عملاء محتملون crm",needs:"frontdesk" },
  { href:"/ortho",label:"متابعة التقويم",hint:"Orthodontics",icon:"tooth",keywords:"تقويم شد سلك" },
  { href:"/imaging",label:"التصوير والأشعة",hint:"Imaging Center",icon:"scan",keywords:"اشعة صور بانوراما سيفالو تصوير" },
  { href:"/documents",label:"مركز المستندات",hint:"Documents",icon:"file",keywords:"مستندات تقارير موافقات ملفات pdf" },
  { href:"/lab",label:"المختبر",hint:"Lab",icon:"flask",keywords:"مختبر تركيبات معمل" },
  { href:"/recall",label:"المتابعة والاستدعاء",hint:"Recall",icon:"phone",keywords:"استدعاء متابعة متغيب" },
  { href:"/finance",label:"المالية",hint:"الصندوق والفواتير",icon:"wallet",keywords:"مالية صندوق فاتورة قبض صرف",needs:"money" },
  { href:"/inventory",label:"المخزون",hint:"Inventory",icon:"box",keywords:"مخزون مواد صرف رصيد" },
  { href:"/tasks",label:"مهام الفريق",hint:"Staff Tasks",icon:"clipboard",keywords:"مهام فريق task" },
  { href:"/messages",label:"رسائل الفريق",hint:"Messages",icon:"chat",keywords:"رسائل فريق" },
  { href:"/report",label:"تقرير التشغيل",hint:"Reports",icon:"chart",keywords:"تقرير يومي تشغيل" },
  { href:"/executive",label:"غرفة القيادة",hint:"Executive",icon:"chart",keywords:"ادارة مؤشرات قيادة",needs:"admin" },
  { href:"/settings",label:"الإعدادات",hint:"Settings",icon:"settings",keywords:"اعدادات مستخدمين صلاحيات",needs:"admin" },
];

export function CommandPalette({ compact = false }: { compact?: boolean }) {
  const session=useSession();
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState("");
  const [patients,setPatients]=useState<PatientHit[]>([]);
  const [loading,setLoading]=useState(false);
  const inputRef=useRef<HTMLInputElement>(null);

  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){
        event.preventDefault();setOpen(true);
      }
      if(event.key==="Escape")setOpen(false);
    };
    window.addEventListener("keydown",onKey);
    return()=>window.removeEventListener("keydown",onKey);
  },[]);

  useEffect(()=>{
    if(open)setTimeout(()=>inputRef.current?.focus(),20);
    else{setQuery("");setPatients([]);}
  },[open]);

  useEffect(()=>{
    if(!open||query.trim().length<2){setPatients([]);return;}
    const timer=setTimeout(()=>{void(async()=>{
      setLoading(true);
      try{
        const response=await fetch(`/api/patients?q=${encodeURIComponent(query.trim())}`,{cache:"no-store"});
        if(response.ok)setPatients(((await response.json()) as PatientHit[]).slice(0,7));
      }finally{setLoading(false);}
    })();},220);
    return()=>clearTimeout(timer);
  },[open,query]);

  const allowed=useMemo(()=>COMMANDS.filter(command=>
    command.needs==="admin"?isAdmin(session?.role)
      :command.needs==="money"?canHandleMoney(session?.role)
      :command.needs==="frontdesk"?session?.role==="admin"||session?.role==="reception"
      :true
  ),[session?.role]);

  const commands=useMemo(()=>{
    const q=query.trim().toLowerCase();
    if(!q)return allowed.slice(0,8);
    return allowed.filter(command=>(command.label+" "+command.hint+" "+command.keywords).toLowerCase().includes(q)).slice(0,8);
  },[allowed,query]);

  const go=(href:string)=>{setOpen(false);window.location.href=href;};

  return <>
    <button type="button" onClick={()=>setOpen(true)}
      aria-label="بحث سريع"
      className={compact
        ?"grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500"
        :"relative h-10 w-full rounded-2xl border border-slate-200 bg-slate-50 text-right text-[11px] font-semibold text-slate-400 transition hover:border-sky-200 hover:bg-white"}>
      {compact?<Icon name="search" className="h-4 w-4"/>:<>
        <Icon name="search" className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2"/>
        <span className="pr-10">ابحث عن مريض، موعد، تقرير أو إجراء…</span>
        <span className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-black text-slate-400">Ctrl K</span>
      </>}
    </button>

    {open?<div className="fixed inset-0 z-[100] bg-slate-950/45 p-3 backdrop-blur-sm" onMouseDown={()=>setOpen(false)}>
      <div className="mx-auto mt-[8vh] w-full max-w-2xl overflow-hidden rounded-[26px] border border-white/20 bg-white shadow-2xl" onMouseDown={event=>event.stopPropagation()}>
        <div className="relative border-b border-slate-100 p-3">
          <Icon name="search" className="absolute right-5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"/>
          <input ref={inputRef} value={query} onChange={e=>setQuery(e.target.value)}
            placeholder="اكتب اسم مريض أو اسم شاشة…" className="h-12 w-full bg-transparent pr-11 pl-12 text-sm font-bold text-slate-900 outline-none"/>
          <button onClick={()=>setOpen(false)} className="absolute left-4 top-1/2 -translate-y-1/2 rounded-lg border border-slate-200 px-2 py-1 text-[9px] font-black text-slate-400">ESC</button>
        </div>
        <div className="max-h-[68vh] overflow-y-auto p-3">
          {patients.length>0||loading?<section className="mb-3">
            <p className="mb-2 px-2 text-[9px] font-black text-slate-400">المرضى</p>
            <div className="space-y-1">{patients.map(patient=><button key={patient.id} onClick={()=>go(`/patients/${patient.id}`)}
              className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-right hover:bg-sky-50">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 text-[9px] font-black text-slate-600">{patient.fullName.trim().slice(0,2)}</span>
              <span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-black text-slate-900">{patient.fullName}</span><span className="mt-0.5 block text-[8px] font-semibold text-slate-400">{patient.patientNumber}{patient.phone?` · ${patient.phone}`:""}</span></span>
              {patient.medicalAlert?<span className="rounded-full bg-rose-50 px-2 py-1 text-[8px] font-black text-rose-700">تنبيه</span>:null}
            </button>)}
            {loading&&patients.length===0?<p className="px-3 py-2 text-[9px] text-slate-400">جارٍ البحث…</p>:null}</div>
          </section>:null}

          <section>
            <p className="mb-2 px-2 text-[9px] font-black text-slate-400">الشاشات والإجراءات</p>
            {commands.length===0&&patients.length===0&&!loading?<p className="rounded-2xl bg-slate-50 p-5 text-center text-[10px] font-semibold text-slate-400">لا توجد نتيجة مطابقة.</p>:
            <div className="grid gap-1 sm:grid-cols-2">{commands.map(command=><button key={command.href} onClick={()=>go(command.href)}
              className="flex items-center gap-3 rounded-2xl px-3 py-3 text-right hover:bg-slate-50">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 text-slate-600"><Icon name={command.icon} className="h-4 w-4"/></span>
              <span><span className="block text-[10px] font-black text-slate-900">{command.label}</span><span className="mt-0.5 block text-[8px] font-semibold text-slate-400">{command.hint}</span></span>
            </button>)}</div>}
          </section>
        </div>
      </div>
    </div>:null}
  </>;
}
