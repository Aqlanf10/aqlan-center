import type { PatientTab as Tab, TreatmentSubTab } from "@/lib/patient-navigation";

export const TABS: [Tab, string, string][] = [
  ["summary", "الملخص", "📊"],
  ["treatment", "العلاج", "🦷"],
  ["today", "زيارة اليوم", "🪑"],
  ["account", "الحساب", "💳"],
  ["prescriptions", "الوصفات الطبية", "℞"],
  ["files", "الأشعة والملفات", "🗂️"],
];

export const TREATMENT_SUBTABS: { id: TreatmentSubTab; title: string; icon: string; desc: string }[] = [
  { id: "chart", title: "المخطط السني", icon: "🦷", desc: "خريطة الأسنان، الحشوات، والمعالجات السريرية" },
  { id: "plans", title: "خطط العلاج", icon: "📋", desc: "الخطط العلاجية، التكلفة، والأقساط المالية" },
  { id: "cases", title: "الحالات والمشاكل", icon: "🩺", desc: "الحالات التخصصية، قائمة المشاكل، وترتيب الخطة الشاملة" },
  { id: "endo", title: "علاج الجذور", icon: "🦷", desc: "التشخيص، القنوات وأطوالها العاملة، الجلسات، والتاج بعد العلاج" },
  { id: "ortho", title: "التقويم وسيفالو WebCeph", icon: "📐", desc: "الحالة التقويمية، دراسات ويب سيف، وسلسلة الأسلاك" },
  { id: "lab", title: "المعمل والتركيبات", icon: "🧪", desc: "طلبات التيجان والجسور والمختبرات" },
  { id: "referrals", title: "الإحالات", icon: "📨", desc: "خطاب إحالة إلى الجرّاح أو الأخصائي، ونتيجتها حين تعود" },
  { id: "materials", title: "المستهلكات", icon: "📦", desc: "المواد والأدوات المصروفة للمريض" },
];
