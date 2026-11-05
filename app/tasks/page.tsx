"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { PatientPicker, type PatientPick } from "@/components/PatientPicker";

type TaskStatus = "todo" | "in_progress" | "done" | "cancelled";
type TaskPriority = "low" | "normal" | "high" | "urgent";

interface Task {
  id: number;
  title: string;
  details: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  assignedTo: number | null;
  assignedName: string | null;
  patientId: number | null;
  patientName: string | null;
  dueDate: string | null;
  createdByName: string | null;
  completedAt: string | null;
  createdAt: string;
}
interface Staff { id: number; username: string; displayName: string; role: string }

const PRIORITY_LABEL: Record<TaskPriority,string> = {
  low:"منخفضة",normal:"عادية",high:"عالية",urgent:"عاجلة",
};
const PRIORITY_STYLE: Record<TaskPriority,string> = {
  low:"bg-slate-100 text-slate-600",normal:"bg-sky-50 text-sky-700",
  high:"bg-amber-50 text-amber-700",urgent:"bg-rose-50 text-rose-700",
};

export default function TasksPage() {
  const [tasks,setTasks]=useState<Task[]>([]);
  const [staff,setStaff]=useState<Staff[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [showNew,setShowNew]=useState(false);
  const [dragging,setDragging]=useState<Task|null>(null);

  const [title,setTitle]=useState("");
  const [details,setDetails]=useState("");
  const [priority,setPriority]=useState<TaskPriority>("normal");
  const [assignedTo,setAssignedTo]=useState("");
  const [dueDate,setDueDate]=useState("");
  const [patient,setPatient]=useState<PatientPick|null>(null);

  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const [tasksResponse,staffResponse]=await Promise.all([
        fetch("/api/tasks",{cache:"no-store"}),
        fetch("/api/staff-directory",{cache:"no-store"}),
      ]);
      const tasksPayload=await tasksResponse.json();
      if(!tasksResponse.ok) throw new Error(tasksPayload?.message??"تعذّر تحميل المهام.");
      setTasks(tasksPayload as Task[]);
      if(staffResponse.ok) setStaff(await staffResponse.json());
      setError(null);
    }catch(e){setError(e instanceof Error?e.message:"تعذّر التحميل.");}
    finally{setLoading(false);}
  },[]);

  useEffect(()=>{void load();},[load]);

  const create=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(busy||title.trim().length<2)return;
    setBusy(true);setError(null);
    try{
      const response=await fetch("/api/tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        title:title.trim(),details:details.trim()||null,priority,assignedTo:assignedTo||null,
        dueDate:dueDate||null,patientId:patient?.id??null,
      })});
      const payload=await response.json().catch(()=>null);
      if(!response.ok){setError(payload?.message??"تعذّر إنشاء المهمة.");return;}
      setTitle("");setDetails("");setPriority("normal");setAssignedTo("");setDueDate("");setPatient(null);setShowNew(false);
      await load();
    }catch{setError("تعذّر الاتصال بالخادم.");}
    finally{setBusy(false);}
  };

  const update=async(task:Task,patch:Record<string,unknown>)=>{
    if(busy)return;
    setBusy(true);setError(null);
    try{
      const response=await fetch(`/api/tasks/${task.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(patch)});
      const payload=await response.json().catch(()=>null);
      if(!response.ok){setError(payload?.message??"تعذّر تحديث المهمة.");return;}
      setTasks(current=>current.map(one=>one.id===task.id?payload as Task:one));
    }catch{setError("تعذّر الاتصال بالخادم.");}
    finally{setBusy(false);}
  };

  const counts=useMemo(()=>({
    todo:tasks.filter(t=>t.status==="todo").length,
    in_progress:tasks.filter(t=>t.status==="in_progress").length,
    done:tasks.filter(t=>t.status==="done").length,
    urgent:tasks.filter(t=>t.status!=="done"&&t.status!=="cancelled"&&t.priority==="urgent").length,
  }),[tasks]);

  const columns:{status:TaskStatus;label:string;hint:string}[]=[
    {status:"todo",label:"للعمل",hint:"لم تبدأ"},
    {status:"in_progress",label:"قيد التنفيذ",hint:"يعمل عليها الآن"},
    {status:"done",label:"مكتملة",hint:"أُنجزت"},
    {status:"cancelled",label:"ملغاة",hint:"أُغلقت دون تنفيذ"},
  ];

  return <main className="mx-auto max-w-[1560px] p-3 pb-24 sm:p-5">
    <section className="mb-4 rounded-[26px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_40px_rgba(15,23,42,.045)] sm:p-5">
      <div className="flex flex-wrap items-start gap-4">
        <span className="grid h-12 w-12 place-items-center rounded-[18px] bg-slate-950 text-white"><Icon name="clipboard" className="h-5 w-5"/></span>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-black text-violet-700">STAFF TASKS</p>
          <h1 className="mt-1 text-xl font-black tracking-tight text-slate-950">مهام الفريق</h1>
          <p className="mt-1 text-[10px] font-semibold text-slate-400">مهمة لها صاحب ومريض وموعد استحقاق وحالة — لا تضيع داخل الرسائل.</p>
        </div>
        <button onClick={()=>setShowNew(v=>!v)} className="inline-flex items-center gap-2 rounded-2xl bg-slate-950 px-4 py-2.5 text-[10px] font-black text-white">
          <Icon name={showNew?"back":"plus"} className="h-4 w-4"/>{showNew?"إغلاق":"مهمة جديدة"}
        </button>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-4">
        <Mini label="للعمل" value={counts.todo}/><Mini label="قيد التنفيذ" value={counts.in_progress}/><Mini label="مكتملة" value={counts.done}/><Mini label="عاجلة مفتوحة" value={counts.urgent} alert={counts.urgent>0}/>
      </div>
    </section>

    {error?<p role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700">{error}</p>:null}

    {showNew?<form onSubmit={create} className="mb-4 rounded-[24px] border border-sky-200 bg-white p-4 shadow-[0_10px_35px_rgba(14,165,233,.05)]">
      <div className="grid gap-3 lg:grid-cols-2">
        <label className="lg:col-span-2"><span className="mb-1 block text-[9px] font-black text-slate-500">عنوان المهمة</span>
          <input value={title} onChange={e=>setTitle(e.target.value)} autoFocus className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs outline-none focus:border-sky-300 focus:bg-white"/></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">المكلّف</span>
          <select value={assignedTo} onChange={e=>setAssignedTo(e.target.value)} className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold">
            <option value="">الفريق / غير معيّن</option>{staff.map(one=><option key={one.id} value={one.id}>{one.displayName}</option>)}
          </select></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">الأولوية</span>
          <select value={priority} onChange={e=>setPriority(e.target.value as TaskPriority)} className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold">
            <option value="low">منخفضة</option><option value="normal">عادية</option><option value="high">عالية</option><option value="urgent">عاجلة</option>
          </select></label>
        <label><span className="mb-1 block text-[9px] font-black text-slate-500">تاريخ الاستحقاق</span>
          <input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)} className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-bold"/></label>
        <div><span className="mb-1 block text-[9px] font-black text-slate-500">مرتبطة بمريض (اختياري)</span><PatientPicker value={patient} onChange={setPatient}/></div>
        <label className="lg:col-span-2"><span className="mb-1 block text-[9px] font-black text-slate-500">التفاصيل</span>
          <textarea value={details} onChange={e=>setDetails(e.target.value)} rows={3} className="w-full resize-none rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs outline-none focus:border-sky-300 focus:bg-white"/></label>
      </div>
      <button disabled={busy||title.trim().length<2} className="mt-3 rounded-2xl bg-slate-950 px-5 py-3 text-xs font-black text-white disabled:opacity-40">إنشاء المهمة</button>
    </form>:null}

    {loading&&tasks.length===0?<p className="rounded-[24px] border border-slate-200 bg-white p-10 text-center text-xs text-slate-400">جارٍ تحميل المهام…</p>:
    <div className="overflow-x-auto">
      <div className="grid min-w-[980px] grid-cols-4 gap-3">
        {columns.map(column=>{
          const list=tasks.filter(t=>t.status===column.status);
          return <section key={column.status} onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect="move";}}
            onDrop={()=>{if(dragging&&dragging.status!==column.status)void update(dragging,{status:column.status});setDragging(null);}}
            className="min-h-[620px] rounded-[24px] border border-slate-200 bg-slate-50/60 p-2">
            <div className="mb-2 flex items-center justify-between rounded-2xl bg-white px-3 py-2.5 shadow-sm">
              <div><p className="text-[10px] font-black text-slate-800">{column.label}</p><p className="text-[8px] text-slate-400">{column.hint}</p></div>
              <span className="rounded-full bg-slate-100 px-2 py-1 text-[9px] font-black text-slate-500">{list.length}</span>
            </div>
            <div className="space-y-2">{list.map(task=><article key={task.id} draggable onDragStart={e=>{e.dataTransfer.effectAllowed="move";setDragging(task);}}
              className="cursor-grab rounded-2xl border border-slate-200 bg-white p-3 shadow-sm active:cursor-grabbing">
              <div className="flex items-start gap-2"><p className="min-w-0 flex-1 text-[11px] font-black leading-5 text-slate-900">{task.title}</p>
                <span className={`rounded-full px-2 py-1 text-[8px] font-black ${PRIORITY_STYLE[task.priority]}`}>{PRIORITY_LABEL[task.priority]}</span></div>
              {task.details?<p className="mt-2 line-clamp-3 text-[9px] leading-5 text-slate-500">{task.details}</p>:null}
              <div className="mt-3 space-y-1 text-[8px] font-semibold text-slate-400">
                <p>المكلّف: <span className="font-black text-slate-600">{task.assignedName||"غير معيّن"}</span></p>
                {task.patientId?<p>المريض: <a href={`/patients/${task.patientId}`} className="font-black text-sky-700">{task.patientName}</a></p>:null}
                {task.dueDate?<p>الاستحقاق: <span className="font-black text-slate-600">{task.dueDate}</span></p>:null}
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {task.status==="todo"?<button onClick={()=>void update(task,{status:"in_progress"})} className="rounded-lg bg-violet-50 px-2 py-1.5 text-[8px] font-black text-violet-700">ابدأ</button>:null}
                {task.status==="in_progress"?<button onClick={()=>void update(task,{status:"done"})} className="rounded-lg bg-emerald-50 px-2 py-1.5 text-[8px] font-black text-emerald-700">تمت</button>:null}
                {task.status!=="done"&&task.status!=="cancelled"?<button onClick={()=>void update(task,{status:"cancelled"})} className="rounded-lg bg-slate-100 px-2 py-1.5 text-[8px] font-black text-slate-500">إلغاء</button>:null}
              </div>
            </article>)}</div>
          </section>;
        })}
      </div>
    </div>}
  </main>;
}

function Mini({label,value,alert=false}:{label:string;value:number;alert?:boolean}){
  return <div className={`rounded-2xl border p-3 ${alert?"border-rose-100 bg-rose-50":"border-slate-200 bg-slate-50"}`}><p className="text-[9px] font-black text-slate-400">{label}</p><p className={`mt-1 text-lg font-black ${alert?"text-rose-700":"text-slate-900"}`}>{value}</p></div>;
}
