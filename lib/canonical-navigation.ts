/** Browser-safe projection of the canonical workspace. A page appears here only when
 * its whole UI→HTTP→domain path admits canonical sessions (proved by the built
 * application journeys in __tests__/security-http/canonical-*.test.ts). Navigation
 * never grants: every route re-proves the exact capability server-side. */
import { HR_ENTRY_GRANTS } from "./hr-navigation";
import type { StaffCapability } from "./staff-capability-catalogue";

export type CanonicalRecordScopeView = "none" | "own" | "all";
export interface CanonicalPage {
 readonly href: string;
 readonly label: string;
 /** Any one of these grants shows the entry (owner sees all). Empty: no capability
  * gate beyond `record`. */
 readonly anyOf: readonly StaffCapability[];
 /** The page lists records: shown only when that record scope is not `none`. */
 readonly record?: "patient" | "appointment";
 /** The page needs the WHOLE record scope (`all`), not `own` (for example the online
  * booking queue, whose people are not anyone's patients yet). */
 readonly wholeScope?: boolean;
 /** Only this exact path: nested paths (for example a patient profile) are separate
  * pages that are registered only once their own routes are canonical. */
 readonly exact?: boolean;
 /** A parameterised page (for example one patient's file): matched by this pattern
  * instead of `href`, and never listed in the navigation. */
 readonly pattern?: RegExp;
 /** Restricted exclusively to the cryptographically bound protected owner. */
 readonly ownerOnly?: boolean;
 readonly description: string;
}
export interface CanonicalRecordScopes {
 readonly role?: string;
 readonly patientScope?: CanonicalRecordScopeView;
 readonly appointmentScope?: CanonicalRecordScopeView;
 readonly linkedClinician?: boolean;
}

/** My Work combines two independently authorized personal reads, not a generic
 * clinic inbox. The server re-proves the clinician link and each scope. */
export function canonicalMyWorkAccess(capabilities: readonly string[] | undefined, owner: boolean | undefined, scopes: CanonicalRecordScopes) {
 const linked = scopes.linkedClinician === true;
 const patient = linked && (owner === true || scopes.patientScope === "own" || scopes.patientScope === "all");
 const has = (grant: string) => owner === true || capabilities?.includes(grant) === true;
 return {
  schedule: linked && (owner === true || scopes.appointmentScope === "own" || scopes.appointmentScope === "all"),
  referrals: patient && has("clinical.referrals.manage"),
  // Mirrors the existing patient-file projection. A referral grant alone does
  // not give access to clinical content or to an arrived visit.
  care: patient && ["clinical.plans.view", "clinical.visits.document", "clinical.xrays.view"].some(has),
 };
}
export const CANONICAL_PAGES: readonly CanonicalPage[] = Object.freeze([
 { href: "/visits", label: "قائمة اليوم", anyOf: [], record: "patient", exact: true, description: "المنتظرون والكراسي وتسجيل الوصول لمرضى نطاقك اليوم." },
 { href: "/appointments", label: "المواعيد", anyOf: [], record: "appointment", exact: true, description: "مواعيد اليوم ضمن نطاق مواعيدك، وجاهزية أعمال المختبر، وجدولك الشخصي." },
 { href: "/requests", label: "طلبات الحجز", anyOf: ["appointments.create"], record: "appointment", wholeScope: true, exact: true, description: "طلبات الحجز الإلكتروني: تأكيدها عبر محرّك السعة أو رفضها، الأقدم أولًا." },
 { href: "/waiting-list", label: "قائمة الانتظار", anyOf: [], record: "appointment", exact: true, description: "من لم يجد موعدًا: المكالمات وتفضيلات الموعد والإغلاق ضمن مواعيد نطاقك." },
 { href: "/recall", label: "المتابعة", anyOf: [], record: "patient", exact: true, description: "مواعيد مضت بلا إغلاق، ومن لم يحضر، ومن انقطع عن المتابعة — ضمن نطاق مرضاك." },
 { href: "/patients", label: "المرضى", anyOf: [], record: "patient", exact: true, description: "البحث عن المرضى وتصفّح قائمتهم ضمن نطاق مرضاك المسموح." },
 { href: "/ortho", label: "متابعة التقويم", anyOf: ["clinical.ortho.view"], record: "patient", exact: true, description: "حالات المتابعة ضمن نطاق مرضاك؛ تفاصيل المواعيد حسب نطاق مواعيدك المستقل." },
 { href: "/lab", label: "المختبر", anyOf: ["clinical.lab.view"], record: "patient", exact: true, description: "أعمال المختبر ضمن نطاق مرضاك: المتأخر والمستحق اليوم وما وصل ولم يُركّب؛ والمتابعة الشاملة لمن نطاقه كل المرضى." },
 { href: "/hr", label: "الموارد البشرية والمهام", anyOf: HR_ENTRY_GRANTS, exact: true, description: "ملفات الطاقم والمهام والعقود والدوام والإجازات والمسير حسب صلاحياتك." },
 { href: "/my-work", label: "عملي السريري", anyOf: ["clinical.referrals.manage"], record: "patient", exact: true, description: "الإحالات إليك ومنك وما عاد إليك ضمن نطاق مرضاك، وجدول مواعيدك اليوم؛ لحساب مرتبط بطبيب." },
 { href: "/finance", label: "الصندوق والورديات", anyOf: ["finance.shifts.view"], exact: true, description: "إجماليات الصندوق، تفاصيل الحركات المسموحة، وفتح الوردية وإقفالها بحسب صلاحياتك." },
 { href: "/finance/commissions", label: "العمولات والمستحقات", anyOf: ["finance.commissions.view-own", "finance.commissions.view-all"], exact: true, description: "مستحقاتك أو عمولات الأطباء حسب صلاحيتك، مع التفصيل لكل عملة وفترة." },
 { href: "/finance/reports", label: "التقرير المالي", anyOf: ["reports.financial.view"], exact: true, description: "الإيرادات والمصروفات والصافي بحسب صلاحية كل بند." },
 { href: "/finance/insurance", label: "ذمم شركات التأمين", anyOf: ["reports.financial.view"], exact: true, description: "كشف ذمم وموافقات وتحصيلات شركات التأمين مصنّفة بكل عملة على حدة." },
 { href: "/finance/insurance/settings", label: "إعدادات شركات التأمين", anyOf: ["finance.parties.manage"], exact: true, description: "شركات التأمين المتعاقدة ونسب التغطية والحسابات المحاسبية المرتبطة." },
 { href: "/patients/[id]", label: "ملف المريض", anyOf: [], record: "patient", pattern: /^\/patients\/[1-9][0-9]{0,9}$/, description: "ملف مريضٍ ضمن نطاق مرضاك." },
 { href: "/visits/[id]", label: "الزيارة", anyOf: ["clinical.plans.view", "clinical.visits.document", "clinical.xrays.view"], record: "patient", pattern: /^\/visits\/[1-9][0-9]{0,9}$/, description: "زيارةٌ ضمن نطاق مرضاك: التوثيق والإجراءات، والمبالغ لمن يملك عرض الفواتير." },
 { href: "/settings/users", exact: true, label: "صلاحيات الطاقم", anyOf: ["staff.view"], description: "إدارة حساب الموظف وصلاحياته الموثّقة." },
 // Print links are opened from their source records. The server checks the document,
 // its owner, the current actor and its projections before rendering any private data.
 { href: "/print/prescription/[id]", pattern: /^\/print\/prescription\/[1-9]\d*$/, label: "الوصفة الطبية", anyOf: ["clinical.prescriptions.write"], record: "patient", description: "طباعة وصفة محفوظة من ملف المريض." },
 { href: "/print/receipt/[id]", pattern: /^\/print\/receipt\/[1-9]\d*$/, label: "سند القبض", anyOf: ["finance.receipts.print-own", "finance.receipts.print-all"], record: "patient", description: "طباعة السند المصرح به." },
 { href: "/print/invoice/[id]", pattern: /^\/print\/invoice\/[1-9]\d*$/, label: "الفاتورة", anyOf: ["finance.invoices.view"], record: "patient", description: "طباعة فاتورة المريض." },
 { href: "/print/statement/[id]", pattern: /^\/print\/statement\/[1-9]\d*$/, label: "كشف المريض", anyOf: ["finance.patient-ledger.view"], record: "patient", description: "طباعة كشف حساب المريض." },
 { href: "/print/party/[id]", pattern: /^\/print\/party\/[1-9]\d*$/, label: "كشف الجهة", anyOf: ["finance.suppliers.view"], description: "طباعة كشف حساب الجهة." },
 { href: "/print/commission-statement/[id]", pattern: /^\/print\/commission-statement\/[1-9]\d*$/, label: "كشف عمولة الطبيب", anyOf: ["finance.commissions.view-own", "finance.commissions.view-all"], description: "كشف عمولة الطبيب؛ الخادم يثبت نطاق العمولة وارتباط الطبيب مستقلًا." },
 { href: "/print/report", pattern: /^\/print\/report$/, label: "طباعة التقرير", anyOf: ["reports.export", "finance.export"], description: "يشترط الخادم أيضًا صلاحية التقرير المُختار." },
 { href: "/reports/daily-clinic", label: "كشف إقفال اليوم", ownerOnly: true, anyOf: [], exact: true, description: "حضور اليوم والأعمال والتحصيل والمصروفات لكل عملة، للمالك الموثّق." },
 { href: "/executive", exact: true, label: "القيادة", anyOf: ["reports.operational.view", "reports.financial.view"], description: "لوحة قيادة المركز بالتقارير التي يتيحها نطاق الحساب." },
 { href: "/staff-access", pattern: /^\/staff-access$/, label: "صلاحيات الطاقم", anyOf: ["staff.view"], description: "دليل الطاقم وتعديل صلاحيات كل موظف بمراجعة وتدقيق." },
 { href: "/settings/ortho-privacy", label: "خصوصية التقويم", anyOf: ["staff.permissions.edit"], exact: true, description: "قواعد الخصوصية الدقيقة لوحدة تقويم الأسنان، وضع الإدخال الأعمى، والتفويض المقيّد." },
 { href: "/settings/laboratories", label: "دليل المختبرات", anyOf: ["clinical.laboratories.manage"], exact: true, description: "المختبرات وبيانات التواصل ومدة التسليم؛ الحسابات والعملة من شاشة الحسابات." },
 { href: "/settings/lab-pricing", label: "أسعار المختبرات", anyOf: ["finance.cost-prices.view", "finance.lab-prices.edit"], exact: true, description: "أسعار خدمات كل مختبر وتواريخ سريانها؛ الأسعار لمن يملك رؤية التكلفة فقط، والتعديل لمن يملك تعديل الأسعار." },
 { href: "/settings/lab-services", label: "خدمات المختبر", anyOf: ["clinical.lab.view"], exact: true, description: "دليل خدمات المختبر ومددها؛ الإضافة والتعديل لمن يملك تعديل أسعار المختبر. لا أسعار هنا." },
 { href: "/settings", label: "الإعدادات", anyOf: ["settings.view"], exact: true, description: "إعدادات العيادة والتشغيل والمالية؛ تعدّل ما تسمح به صلاحيتك فقط، وما للمالك يبقى للمالك." },
 { href: "/settings/patient-numbering", pattern: /^\/settings\/patient-numbering$/, label: "ترقيم ملفات المرضى والأرشفة", anyOf: [], ownerOnly: true, description: "ضبط البادئة ورقم البداية للملفات الجديدة للمالك المحمي وحده." },
 { href: "/inventory", label: "المخزون", anyOf: ["inventory.references.view"], exact: true, description: "رصيد المخزن الحالي وتنبيهات حدّ الطلب والصلاحية وسجل الحركات بحسب صلاحيتك." },
 { href: "/inventory/review", label: "مراجعة تقييم المخزون", anyOf: ["inventory.costs.view"], exact: true, description: "تقييم المخزون الحالي بالعملة الأساسية وحالات التكلفة المعلومة والتقديرية والمجهولة." },
 { href: "/inventory/procurement", label: "طلبات الشراء", anyOf: ["inventory.requests.view"], description: "طلب مواد جديدة ومتابعة طلباتك أو طلبات المركز بحسب صلاحيتك." },
 { href: "/inventory/procurement/review", label: "اعتماد طلبات الشراء", anyOf: ["inventory.requests.approve"], description: "مراجعة قيم الطلبات واعتمادها أو رفضها باعتماد مستقل." },
 { href: "/inventory/procurement/operations", label: "أوامر الشراء والاستلام", anyOf: ["inventory.orders.view"], description: "إصدار أوامر الموردين، الاستلام والفحص، الحجر، ومطابقة فواتير الموردين." },
 { href: "/inventory/custody", label: "عهدة الأطباء", anyOf: ["inventory.custody.view"], description: "صرف المواد للعهدة، الاستلام، الاستهلاك، الجرد، التالف، والتسوية السنوية." },
 { href: "/inventory/procurement/setup", label: "تهيئة المواد والمواقع", anyOf: ["inventory.references.view"], description: "المواد ووحدات العبوات ومواقع التخزين وحدود اعتماد المشتريات." },
]);
/** Owner grants cover all pages; personal feeds still require a linked clinician. */
export function canonicalPageAllowed(page: CanonicalPage, capabilities: readonly string[] | undefined, isOwner: boolean | undefined, scopes: CanonicalRecordScopes = {}): boolean {
 if (page.href === "/my-work") {
  const access = canonicalMyWorkAccess(capabilities, isOwner, scopes);
  return access.schedule || access.referrals;
 }
 if (page.ownerOnly) return isOwner === true;
 if (isOwner) return true;
 // Mirror readCanonicalFinanceReport. A missing role cannot establish eligibility.
 if (page.href === "/finance/reports" && (!scopes.role || scopes.role === "reception")) return false;
 const granted = new Set(capabilities ?? []);
 if (page.anyOf.length > 0 && !page.anyOf.some(capability => granted.has(capability))) return false;
 if (page.record === "patient") return scopes.patientScope === "all" || (!page.wholeScope && scopes.patientScope === "own");
 if (page.record === "appointment") return scopes.appointmentScope === "all" || (!page.wholeScope && scopes.appointmentScope === "own");
 return page.anyOf.length > 0;
}
/** Navigation entries: allowed pages that are not parameterised. */
export function canonicalPagesFor(capabilities: readonly string[] | undefined, isOwner: boolean | undefined, scopes: CanonicalRecordScopes = {}): CanonicalPage[] {
 // Use the existing Settings entry for the directory. Staff-only readers still
 // need a direct link, without inheriting the ability to open clinic settings.
 const viaSettings = isOwner === true || capabilities?.includes("settings.view");
 return CANONICAL_PAGES.filter(page => !page.pattern && !(viaSettings && page.href === "/settings/users")
  && canonicalPageAllowed(page, capabilities, isOwner, scopes));
}
/** The most specific registered page for a path (nested pages never inherit a parent's grant). */
export function canonicalPageFor(pathname: string): CanonicalPage | null {
 let best: CanonicalPage | null = null;
 for (const page of CANONICAL_PAGES) {
  if (page.pattern) { if (page.pattern.test(pathname)) return page; continue; }
  if ((pathname === page.href || (!page.exact && pathname.startsWith(`${page.href}/`))) && (!best || page.href.length > best.href.length)) best = page;
 }
 return best;
}
export function isCanonicalPage(pathname: string): boolean {
 return canonicalPageFor(pathname) !== null;
}
