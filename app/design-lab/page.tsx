"use client";

import { useState } from "react";

type Tab = "summary" | "clinical" | "visit" | "account" | "files";

const navGroups = [
  { label: "التشغيل", items: ["الرئيسية", "المواعيد", "المرضى"] },
  { label: "السريري", items: ["العلاج", "التقويم", "التصوير والأشعة"] },
  { label: "الإدارة", items: ["المالية", "التقارير", "المختبر", "المخزون"] },
];

const tabs: { key: Tab; label: string; hint: string }[] = [
  { key: "summary", label: "الملخص", hint: "Overview" },
  { key: "clinical", label: "العلاج", hint: "Clinical" },
  { key: "visit", label: "زيارة اليوم", hint: "Chairside" },
  { key: "account", label: "الحساب", hint: "Financial" },
  { key: "files", label: "الملفات", hint: "Imaging" },
];

function Metric({ label, value, note, accent }: { label: string; value: string; note: string; accent: string }) {
  return (
    <div className="rounded-[22px] border border-slate-200/80 bg-white p-4 shadow-[0_8px_30px_rgba(15,23,42,0.04)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold text-slate-400">{label}</p>
          <p className="mt-1 text-lg font-black tracking-tight text-slate-950">{value}</p>
          <p className="mt-1 text-[11px] font-medium text-slate-500">{note}</p>
        </div>
        <span className={"mt-1 h-9 w-2 rounded-full " + accent} />
      </div>
    </div>
  );
}

function SummaryView() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="الموعد القادم" value="اليوم، 4:30 م" note="كرسي 3 · د. عقلان الكامل" accent="bg-sky-500" />
        <Metric label="خطة العلاج" value="تقويم ثابت" note="الشهر 8 من 18 · 44%" accent="bg-violet-500" />
        <Metric label="الرصيد الحالي" value="75,000 ر.ي" note="القسط القادم بعد 12 يومًا" accent="bg-amber-500" />
        <Metric label="المختبر" value="لا توجد أعمال معلقة" note="آخر استلام قبل 21 يومًا" accent="bg-emerald-500" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.45fr_.85fr]">
        <section className="rounded-[24px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-sm font-black text-slate-950">المسار الزمني للمريض</h2>
              <p className="mt-0.5 text-[11px] font-medium text-slate-400">أحدث الأحداث السريرية والمالية في مكان واحد</p>
            </div>
            <button className="rounded-xl px-3 py-1.5 text-[11px] font-bold text-sky-700 hover:bg-sky-50">عرض الكل</button>
          </div>
          <div className="relative px-5 py-2">
            <span className="absolute bottom-6 right-[29px] top-6 w-px bg-slate-200" />
            {[
              ["زيارة تقويم مكتملة", "تم تغيير السلك العلوي إلى 0.016×0.022 NiTi", "اليوم · 11:42 ص", "bg-violet-600"],
              ["دفعة مستلمة", "تم استلام 25,000 ر.ي · سند RC-2048", "اليوم · 11:51 ص", "bg-emerald-600"],
              ["صور تقدم جديدة", "5 صور Intraoral مرتبطة بمرحلة Progress", "18 سبتمبر · 5:10 م", "bg-sky-600"],
              ["موعد متابعة", "تم حجز الموعد القادم بعد 4 أسابيع", "18 سبتمبر · 5:14 م", "bg-slate-700"],
            ].map((event) => (
              <div key={event[0]} className="relative flex gap-3 py-3">
                <span className={"relative z-10 mt-1 h-6 w-6 shrink-0 rounded-[10px] ring-4 ring-white " + event[3]} />
                <div className="min-w-0 flex-1 rounded-2xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-xs font-extrabold text-slate-900">{event[0]}</p>
                    <span className="text-[10px] font-semibold text-slate-400">{event[2]}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-slate-500">{event[1]}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-[24px] border border-rose-200/80 bg-gradient-to-br from-rose-50 to-white p-4 shadow-[0_12px_35px_rgba(190,24,93,0.04)]">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-black text-rose-800">تنبيه طبي مهم</p>
                <p className="mt-0.5 text-[10px] font-semibold text-rose-500">Medical Alert</p>
              </div>
              <span className="h-3 w-3 rounded-full bg-rose-500 ring-4 ring-rose-100" />
            </div>
            <p className="mt-3 text-xs font-bold leading-6 text-slate-800">حساسية من البنسلين — تأكد قبل وصف أي مضاد حيوي.</p>
          </div>

          <div className="rounded-[24px] border border-slate-200/80 bg-white p-4 shadow-[0_12px_35px_rgba(15,23,42,0.04)]">
            <p className="text-xs font-black text-slate-900">إجراءات سريعة</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {["موعد جديد", "تسجيل زيارة", "تحصيل دفعة", "إضافة صورة"].map((label) => (
                <button key={label} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 text-right text-[11px] font-bold text-slate-700 transition hover:border-sky-200 hover:bg-sky-50 hover:text-sky-800">
                  <span className="mb-2 block h-1.5 w-6 rounded-full bg-slate-300" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function ClinicalView() {
  return (
    <div className="grid gap-4 xl:grid-cols-[1.1fr_.9fr]">
      <section className="rounded-[24px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-950">مساحة العلاج السريري</h2>
            <p className="mt-1 text-[11px] font-medium text-slate-400">Diagnosis · Odontogram · Treatment Plan</p>
          </div>
          <button className="rounded-xl bg-slate-950 px-3 py-2 text-[11px] font-bold text-white">إضافة تشخيص</button>
        </div>

        <div className="mt-5 rounded-[22px] border border-slate-200 bg-slate-50/70 p-4">
          <div className="mb-4 flex items-center justify-between">
            <p className="text-xs font-black text-slate-800">المخطط السني</p>
            <div className="flex gap-1">
              <span className="rounded-lg bg-amber-100 px-2 py-1 text-[9px] font-bold text-amber-800">مخطط 3</span>
              <span className="rounded-lg bg-emerald-100 px-2 py-1 text-[9px] font-bold text-emerald-800">منجز 5</span>
            </div>
          </div>
          <div className="grid grid-cols-8 gap-1.5" dir="ltr">
            {[18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28].map((tooth, index) => (
              <button
                key={tooth}
                className={index === 2
                  ? "aspect-square rounded-xl border border-rose-300 bg-rose-50 text-[10px] font-extrabold text-rose-700"
                  : index === 10
                    ? "aspect-square rounded-xl border border-amber-300 bg-amber-50 text-[10px] font-extrabold text-amber-700"
                    : "aspect-square rounded-xl border border-slate-200 bg-white text-[10px] font-extrabold text-slate-500 hover:border-sky-300 hover:text-sky-700"}
              >
                {tooth}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {[
            ["التشخيص الحالي", "Class II Div 1", "Overjet 7 mm"],
            ["الخطة النشطة", "تقويم ثابت", "14 بند علاجي"],
            ["التقدم", "44%", "8 أشهر من 18"],
          ].map((row) => (
            <div key={row[0]} className="rounded-2xl border border-slate-200 bg-white p-3">
              <p className="text-[10px] font-bold text-slate-400">{row[0]}</p>
              <p className="mt-1 text-xs font-black text-slate-900">{row[1]}</p>
              <p className="mt-1 text-[10px] font-medium text-slate-500">{row[2]}</p>
            </div>
          ))}
        </div>
      </section>

      <aside className="space-y-4">
        <div className="rounded-[24px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-black text-slate-950">حالة التقويم</h3>
              <p className="mt-1 text-[10px] font-semibold text-slate-400">Orthodontic Case</p>
            </div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-black text-emerald-700">نشطة</span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <div className="rounded-2xl bg-slate-950 p-3 text-white">
              <p className="text-[9px] font-semibold text-white/55">UPPER WIRE</p>
              <p className="mt-1 text-sm font-black" dir="ltr">0.016×0.022 NiTi</p>
            </div>
            <div className="rounded-2xl bg-slate-950 p-3 text-white">
              <p className="text-[9px] font-semibold text-white/55">LOWER WIRE</p>
              <p className="mt-1 text-sm font-black" dir="ltr">0.016 NiTi</p>
            </div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full w-[44%] rounded-full bg-gradient-to-l from-sky-500 to-cyan-400" />
          </div>
          <div className="mt-2 flex justify-between text-[10px] font-bold text-slate-500">
            <span>الشهر 8</span><span>المتوقع 18 شهرًا</span>
          </div>
        </div>

        <div className="rounded-[24px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
          <h3 className="text-sm font-black text-slate-950">آخر شدّة</h3>
          <p className="mt-3 text-xs font-bold text-slate-800">تغيير السلك العلوي وربط Power Chain من 13 إلى 23.</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {["Power chain","Class II elastics","Hygiene: Good"].map((chip) => (
              <span key={chip} className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[9px] font-bold text-slate-600">{chip}</span>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}

function VisitView() {
  return (
    <div className="grid gap-4 xl:grid-cols-[1.25fr_.75fr]">
      <section className="rounded-[24px] border border-slate-200/80 bg-white p-5 shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-950">زيارة اليوم</h2>
            <p className="mt-1 text-[11px] font-medium text-slate-400">جلسة متابعة تقويم · كرسي 3</p>
          </div>
          <span className="rounded-full bg-sky-50 px-3 py-1.5 text-[10px] font-black text-sky-700">على الكرسي الآن</span>
        </div>

        <div className="mt-5 grid grid-cols-5 gap-2">
          {["حضر", "بدأت", "الإجراء", "التحصيل", "إنهاء"].map((label, index) => (
            <div key={label} className="text-center">
              <span className={index < 3 ? "mx-auto grid h-8 w-8 place-items-center rounded-full bg-sky-600 text-[10px] font-black text-white" : "mx-auto grid h-8 w-8 place-items-center rounded-full border border-slate-200 bg-white text-[10px] font-black text-slate-400"}>
                {index + 1}
              </span>
              <span className="mt-1 block text-[9px] font-bold text-slate-500">{label}</span>
            </div>
          ))}
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <label className="rounded-2xl border border-slate-200 p-3">
            <span className="text-[10px] font-bold text-slate-400">ما تم اليوم</span>
            <textarea defaultValue="تغيير السلك العلوي وربط Power Chain ومراجعة المطاطات." className="mt-2 h-24 w-full resize-none bg-transparent text-xs font-semibold leading-6 text-slate-800 outline-none" />
          </label>
          <div className="rounded-2xl border border-slate-200 p-3">
            <span className="text-[10px] font-bold text-slate-400">الشدّة القادمة</span>
            <div className="mt-3 grid grid-cols-4 gap-2">
              {[3,4,6,8].map((weeks) => (
                <button key={weeks} className={weeks === 4 ? "rounded-xl bg-slate-950 py-2 text-[10px] font-black text-white" : "rounded-xl bg-slate-50 py-2 text-[10px] font-black text-slate-600"}>
                  {weeks} أسابيع
                </button>
              ))}
            </div>
            <button className="mt-3 w-full rounded-xl border border-dashed border-slate-300 py-2.5 text-[10px] font-bold text-slate-500">تحديد تاريخ ووقت الموعد القادم</button>
          </div>
        </div>
      </section>

      <aside className="rounded-[24px] border border-slate-200/80 bg-slate-950 p-5 text-white shadow-[0_16px_45px_rgba(15,23,42,0.18)]">
        <p className="text-[10px] font-bold text-white/50">CHECKOUT</p>
        <h3 className="mt-1 text-lg font-black">إنهاء الزيارة</h3>
        <div className="mt-5 space-y-3">
          {[
            ["رسوم الزيارة", "25,000 ر.ي"],
            ["مدفوع اليوم", "25,000 ر.ي"],
            ["المتبقي", "75,000 ر.ي"],
          ].map((row) => (
            <div key={row[0]} className="flex items-center justify-between border-b border-white/10 pb-3 text-xs">
              <span className="text-white/55">{row[0]}</span><strong>{row[1]}</strong>
            </div>
          ))}
        </div>
        <button className="mt-5 w-full rounded-2xl bg-white py-3 text-xs font-black text-slate-950">إتمام الزيارة والتحصيل</button>
      </aside>
    </div>
  );
}

function AccountView() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Metric label="إجمالي الخطة" value="450,000 ر.ي" note="اتفاق مقفل بعد الموافقة" accent="bg-sky-500" />
        <Metric label="المدفوع" value="375,000 ر.ي" note="83% من إجمالي الاتفاق" accent="bg-emerald-500" />
        <Metric label="المتبقي" value="75,000 ر.ي" note="لا يوجد تأخير حاليًا" accent="bg-amber-500" />
      </div>
      <div className="overflow-hidden rounded-[24px] border border-slate-200/80 bg-white shadow-[0_12px_40px_rgba(15,23,42,0.045)]">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div><h2 className="text-sm font-black text-slate-950">كشف حركة المريض</h2><p className="mt-1 text-[10px] font-semibold text-slate-400">Patient Ledger</p></div>
          <button className="rounded-xl border border-slate-200 px-3 py-2 text-[10px] font-bold text-slate-600">طباعة كشف الحساب</button>
        </div>
        <div className="divide-y divide-slate-100">
          {[
            ["30 سبتمبر 2026","سند قبض RC-2048","دفعة تقويم","+25,000","375,000"],
            ["02 سبتمبر 2026","فاتورة INV-1182","جلسة تقويم","−25,000","350,000"],
            ["02 سبتمبر 2026","سند قبض RC-1987","دفعة تقويم","+25,000","350,000"],
          ].map((row) => (
            <div key={row[1]} className="grid grid-cols-[1.1fr_1fr_.8fr_.7fr_.7fr] gap-2 px-5 py-3 text-[11px]">
              <span className="font-semibold text-slate-500">{row[0]}</span>
              <span className="font-bold text-slate-800">{row[1]}</span>
              <span className="text-slate-500">{row[2]}</span>
              <span className={row[3].startsWith("+") ? "font-black text-emerald-700" : "font-black text-slate-700"}>{row[3]}</span>
              <span className="text-left font-black text-slate-900">{row[4]}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function FilesView() {
  const files = [
    ["Panoramic","OPG · 12 Sep 2026","dark"],
    ["Lateral Ceph","Cephalometric · T2","dark"],
    ["Intraoral Set","5 photos · Progress","blue"],
    ["Extraoral Set","3 photos · Progress","blue"],
    ["Treatment Consent","Signed PDF","light"],
    ["Lab Prescription","Ceramic crown · #36","light"],
  ];
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-black text-slate-950">الملفات والتصوير</h2><p className="mt-1 text-[11px] font-medium text-slate-400">Imaging · Photos · Documents</p></div>
        <button className="rounded-2xl bg-slate-950 px-4 py-2.5 text-[11px] font-bold text-white">رفع ملف جديد</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {files.map((file) => (
          <button key={file[0]} className="group overflow-hidden rounded-[22px] border border-slate-200/80 bg-white text-right shadow-[0_10px_35px_rgba(15,23,42,0.04)] transition hover:-translate-y-0.5 hover:border-sky-200">
            <div className={file[2] === "dark" ? "h-28 bg-gradient-to-br from-slate-800 to-slate-950" : file[2] === "blue" ? "h-28 bg-gradient-to-br from-sky-50 to-cyan-100" : "h-28 bg-slate-50"}>
              <div className="grid h-full place-items-center">
                <span className={file[2] === "dark" ? "h-12 w-16 rounded-xl border border-white/20 bg-white/5" : "h-12 w-16 rounded-xl border border-slate-200 bg-white"} />
              </div>
            </div>
            <div className="p-4">
              <p className="text-xs font-black text-slate-900">{file[0]}</p>
              <p className="mt-1 text-[10px] font-semibold text-slate-400">{file[1]}</p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function DesignLabPatientWorkspace() {
  const [tab, setTab] = useState<Tab>("summary");

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-900" dir="rtl">
      <div className="flex min-h-screen">
        <aside className="hidden w-[248px] shrink-0 border-l border-slate-800 bg-[#0b1727] text-white lg:flex lg:flex-col">
          <div className="flex h-[74px] items-center gap-3 border-b border-white/10 px-5">
            <div className="grid h-10 w-10 place-items-center rounded-[15px] bg-gradient-to-br from-cyan-400 to-sky-600 shadow-lg shadow-sky-950/30">
              <span className="h-4 w-4 rounded-full border-[3px] border-white" />
            </div>
            <div>
              <p className="text-[13px] font-black tracking-tight">AQLAN CENTER</p>
              <p className="mt-0.5 text-[9px] font-semibold tracking-[.12em] text-white/40">CLINIC OPERATING SYSTEM</p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-5">
            {navGroups.map((group) => (
              <div key={group.label} className="mb-5">
                <p className="mb-2 px-3 text-[9px] font-bold text-white/30">{group.label}</p>
                <div className="space-y-1">
                  {group.items.map((item) => {
                    const active = item === "المرضى";
                    return (
                      <button key={item} className={active ? "flex w-full items-center gap-3 rounded-[14px] bg-white px-3 py-2.5 text-right text-[11px] font-bold text-slate-950 shadow-lg shadow-black/10" : "flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-right text-[11px] font-bold text-white/60 transition hover:bg-white/5 hover:text-white"}>
                        <span className={active ? "h-2 w-2 rounded-full bg-sky-500" : "h-2 w-2 rounded-full bg-white/20"} />
                        <span className="flex-1">{item}</span>
                        {item === "المواعيد" ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[9px]">12</span> : null}
                        {item === "التقويم" ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[9px]">4</span> : null}
                        {item === "المختبر" ? <span className="rounded-full bg-white/10 px-2 py-0.5 text-[9px]">3</span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-white/10 p-3">
            <button className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-[11px] font-bold text-white/55 hover:bg-white/5 hover:text-white">
              <span className="h-2 w-2 rounded-full bg-white/20" />
              <span className="flex-1 text-right">الإعدادات</span>
            </button>
            <div className="mt-2 flex items-center gap-3 rounded-2xl bg-white/5 p-3">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-white/10 text-[11px] font-black">ع ك</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[10px] font-black">د. عقلان الكامل</p>
                <p className="mt-0.5 text-[9px] text-white/35">Administrator</p>
              </div>
            </div>
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/90 backdrop-blur-xl">
            <div className="flex h-[74px] items-center gap-3 px-4 sm:px-6">
              <div className="relative min-w-0 max-w-xl flex-1">
                <input className="h-10 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 pl-16 text-[11px] font-semibold text-slate-700 outline-none transition focus:border-sky-300 focus:bg-white focus:ring-4 focus:ring-sky-100" placeholder="ابحث عن مريض، موعد، تقرير أو إجراء…" />
                <span className="absolute left-3 top-1/2 -translate-y-1/2 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[9px] font-black text-slate-400">Ctrl K</span>
              </div>
              <span className="hidden rounded-full border border-sky-100 bg-sky-50 px-3 py-1.5 text-[9px] font-black text-sky-700 sm:block">نسخة تصميمية · بيانات تجريبية</span>
              <button className="relative grid h-10 w-10 place-items-center rounded-2xl border border-slate-200 bg-white">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 ring-4 ring-rose-50" />
              </button>
            </div>
          </header>

          <div className="mx-auto max-w-[1540px] px-4 py-4 sm:px-6 sm:py-5">
            <section className="sticky top-[75px] z-30 rounded-[24px] border border-slate-200/85 bg-white/95 p-4 shadow-[0_12px_40px_rgba(15,23,42,0.055)] backdrop-blur-xl">
              <div className="flex flex-wrap items-center gap-4">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-[18px] bg-gradient-to-br from-slate-800 to-slate-950 text-sm font-black text-white shadow-lg shadow-slate-900/15">م ق</div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-base font-black tracking-tight text-slate-950">محمد أحمد القيسي</h1>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[9px] font-black text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> نشط</span>
                    <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[9px] font-black text-rose-700">حساسية بنسلين</span>
                    <span className="rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-[9px] font-black text-violet-700">تقويم نشط</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-semibold text-slate-400">
                    <span>25 سنة</span><span>ملف #AQ-001842</span><span dir="ltr">+967 777 123 456</span><span>آخر زيارة: اليوم</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-bold text-slate-600 hover:bg-slate-50">اتصال</button>
                  <button className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[10px] font-bold text-slate-600 hover:bg-slate-50">رسالة</button>
                  <button className="rounded-xl bg-slate-950 px-3.5 py-2 text-[10px] font-black text-white">إجراء جديد</button>
                </div>
              </div>

              <div className="mt-4 flex gap-1 overflow-x-auto border-t border-slate-100 pt-3">
                {tabs.map((item) => (
                  <button key={item.key} onClick={() => setTab(item.key)} className={tab === item.key ? "min-w-max rounded-xl bg-slate-950 px-4 py-2 text-right text-white shadow-sm" : "min-w-max rounded-xl px-4 py-2 text-right text-slate-500 transition hover:bg-slate-50 hover:text-slate-900"}>
                    <span className="block text-[10px] font-black">{item.label}</span>
                    <span className={tab === item.key ? "mt-0.5 block text-[8px] font-semibold text-white/45" : "mt-0.5 block text-[8px] font-semibold text-slate-300"}>{item.hint}</span>
                  </button>
                ))}
              </div>
            </section>

            <div className="mt-4">
              {tab === "summary" ? <SummaryView /> : null}
              {tab === "clinical" ? <ClinicalView /> : null}
              {tab === "visit" ? <VisitView /> : null}
              {tab === "account" ? <AccountView /> : null}
              {tab === "files" ? <FilesView /> : null}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
