/** Browser-safe projection of the canonical workspace. A page appears here only when
 * its whole UI→HTTP→domain path admits canonical sessions (proved by the built
 * application journeys in __tests__/security-http/canonical-*.test.ts). Navigation
 * never grants: every route re-proves the exact capability server-side. */
import type { StaffCapability } from "./staff-capability-catalogue";
import { HR_ENTRY_GRANTS } from "./hr-navigation";
import { canonicalLeadershipAccess } from "./canonical-leadership-ui";
import { canonicalFinanceScreenAccess } from "./canonical-finance-ui";
import { canonicalSpecializedSettingsAccess } from "./canonical-specialized-settings-access";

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
 /** Self-only operation available to every admitted canonical subject, including zero grants. */
 readonly authenticatedSelf?: boolean;
 readonly description: string;
}
export interface CanonicalRecordScopes {
 readonly role?: string;
 readonly linkedClinician?: boolean;
 readonly patientScope?: CanonicalRecordScopeView;
 readonly appointmentScope?: CanonicalRecordScopeView;
}
/** Personal clinical work has two independently admitted feeds. A role label
 * never establishes a clinician identity; both server-side reads re-prove
 * the binding and their own record scopes. */
export function canonicalMyWorkAccess(capabilities: readonly string[] | undefined, owner: boolean | undefined, scopes: CanonicalRecordScopes) {
 const linked = scopes.linkedClinician === true;
 const patient = linked && (owner === true || scopes.patientScope === "own" || scopes.patientScope === "all");
 const has = (grant: string) => owner === true || capabilities?.includes(grant) === true;
 return {
  schedule: linked && (owner === true || scopes.appointmentScope === "own" || scopes.appointmentScope === "all"),
  referrals: patient && has("clinical.referrals.manage"),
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
 { href: "/hr", exact: true, label: "الموارد البشرية والمهام", anyOf: HR_ENTRY_GRANTS, description: "المهام والطاقم والحضور والإجازات والعقود والرواتب والتقارير حسب منحك الفعلية." },
 { href: "/my-work", label: "عملي السريري", anyOf: ["clinical.referrals.manage"], record: "patient", exact: true, description: "الإحالات إليك ومنك وما عاد إليك ضمن نطاق مرضاك، وجدول مواعيدك اليوم؛ لحساب مرتبط بطبيب." },
 { href: "/messages", label: "الرسائل", anyOf: ["messages.use"], exact: true, description: "محادثات الطاقم والمرضى ضمن الصلاحية والنطاق." },
 { href: "/reports", label: "التقارير", anyOf: ["reports.operational.view", "reports.financial.view"], exact: true, description: "التقارير التشغيلية والمالية بحسب الإذن ونطاق كل تقرير." },
 { href: "/reports/daily-clinic", label: "كشف إقفال اليوم", anyOf: [], ownerOnly: true, exact: true, description: "التقرير الكامل للمالك الموثّق وحده." },
 { href: "/finance", label: "الصندوق والورديات", anyOf: ["finance.shifts.view"], exact: true, description: "إجماليات الصندوق، تفاصيل الحركات المسموحة، وفتح الوردية وإقفالها بحسب صلاحياتك." },
 { href: "/finance/reports", label: "التقارير المالية", anyOf: ["reports.financial.view"], exact: true, description: "التقارير المالية لمن يملك المنحة المناسبة." },
 { href: "/finance/commissions", label: "العمولات", anyOf: ["finance.commissions.view-all", "finance.commissions.view-own"], exact: true, description: "عمولاتك أو عمولات الفريق بحسب المنحة والربط المثبت." },
 { href: "/finance/accounting", label: "الدفاتر المحاسبية", anyOf: ["reports.financial.view"], exact: true, description: "قراءة دفتر الأستاذ وفق الحوكمة؛ الكتابة مستقلة." },
 { href: "/finance/debts", label: "مديونية المرضى", anyOf: ["finance.patient-ledger.view"], record: "patient", exact: true, description: "مديونية المرضى ضمن نطاق الحساب." },
 { href: "/finance/parties", label: "الجهات", anyOf: ["finance.suppliers.view"], exact: true, description: "حسابات الجهات والموردين وأوامر السداد المصرح بها." },
 { href: "/finance/parties/[id]", label: "كشف الجهة", anyOf: ["finance.suppliers.view"], pattern: /^\/finance\/parties\/[1-9]\d*$/, description: "كشف الجهة المحددة ضمن الإذن." },
 { href: "/finance/reconciliation", label: "إقفال ومطابقة اليومية", anyOf: ["finance.reconciliation.view"], exact: true, description: "المطابقة والإقفال وفق المنح المستقلة." },
 { href: "/finance/fx", label: "أسعار الصرف", anyOf: ["finance.reconciliation.view"], exact: true, description: "عرض أسعار التحويل؛ لا يُنشئ حركة مالية." },
 { href: "/finance/expense-categories", label: "بنود المصروفات", anyOf: ["finance.expenses.view"], exact: true, description: "عرض دليل المصروفات؛ التعديل والتصدير لهما منح مستقلة." },
 { href: "/finance/services", label: "أسعار الخدمات", anyOf: ["finance.service-prices.view"], exact: true, description: "عرض الأسعار؛ التعديل مرتبط بمنحة مستقلة." },
 { href: "/finance/lab-accounting", label: "محاسبة المعامل", anyOf: ["finance.reconciliation.view"], exact: true, description: "مطابقة حسابات المعامل بالقيمة المكافئة الأساسية؛ التعديل بمنحة المطابقة المستقلة." },
 { href: "/finance/opening", label: "الأرصدة الافتتاحية", anyOf: ["finance.reconciliation.view", "finance.opening-balances.manage"], exact: true, description: "رصد أرصدة المرضى في نطاقك أو الجهات بإذن مستقل؛ صلاحيات التعديل منفصلة." },
 { href: "/finance/plans", label: "خطط الأقساط", anyOf: ["finance.invoices.view", "finance.patient-ledger.view"], exact: true, record: "patient", description: "قراءة الأقساط ضمن نطاق المرضى عند اجتماع منحتي الأسعار والحساب؛ لا مراسلات تلقائية." },
 { href: "/finance/insurance", label: "ذمم شركات التأمين", anyOf: ["reports.financial.view"], exact: true, description: "كشف ذمم وموافقات وتحصيلات شركات التأمين مصنّفة بكل عملة على حدة." },
 { href: "/finance/insurance/settings", label: "إعدادات شركات التأمين", anyOf: ["finance.parties.manage"], exact: true, description: "شركات التأمين المتعاقدة ونسب التغطية والحسابات المحاسبية المرتبطة." },
 { href: "/patients/[id]", label: "ملف المريض", anyOf: [], record: "patient", pattern: /^\/patients\/[1-9][0-9]{0,9}$/, description: "ملف مريضٍ ضمن نطاق مرضاك." },
 { href: "/visits/[id]", label: "الزيارة", anyOf: ["clinical.plans.view", "clinical.visits.document", "clinical.xrays.view"], record: "patient", pattern: /^\/visits\/[1-9][0-9]{0,9}$/, description: "زيارةٌ ضمن نطاق مرضاك: التوثيق والإجراءات، والمبالغ لمن يملك عرض الفواتير." },
 { href: "/settings/users", exact: true, label: "صلاحيات الطاقم", anyOf: ["staff.view"], description: "إدارة حساب الموظف وصلاحياته الموثّقة." },
 // Print links are opened from their source records. The server checks the document,
 // its owner, the current actor and its projections before rendering any private data.
 { href: "/print/receipt/[id]", pattern: /^\/print\/receipt\/[1-9]\d*$/, label: "سند القبض", anyOf: ["finance.receipts.print-own", "finance.receipts.print-all"], record: "patient", description: "طباعة السند المصرح به." },
 { href: "/print/invoice/[id]", pattern: /^\/print\/invoice\/[1-9]\d*$/, label: "الفاتورة", anyOf: ["finance.invoices.view"], record: "patient", description: "طباعة فاتورة المريض." },
 { href: "/print/statement/[id]", pattern: /^\/print\/statement\/[1-9]\d*$/, label: "كشف المريض", anyOf: ["finance.patient-ledger.view"], record: "patient", description: "طباعة كشف حساب المريض." },
 { href: "/print/party/[id]", pattern: /^\/print\/party\/[1-9]\d*$/, label: "كشف الجهة", anyOf: ["finance.suppliers.view"], description: "طباعة كشف حساب الجهة." },
 { href: "/print/commission-statement/[id]", pattern: /^\/print\/commission-statement\/[1-9]\d*$/, label: "كشف العمولة", anyOf: ["finance.commissions.view-all", "finance.commissions.view-own"], description: "كشف العمولات داخل نطاق الإذن." },
 { href: "/print/report", pattern: /^\/print\/report$/, label: "طباعة التقرير", anyOf: ["reports.export", "finance.export"], description: "يشترط الخادم أيضًا صلاحية التقرير المُختار." },
 { href: "/executive", exact: true, label: "القيادة", anyOf: ["reports.operational.view", "reports.financial.view"], description: "لوحة قيادة المركز بالتقارير التي يتيحها نطاق الحساب." },
 { href: "/staff-access", pattern: /^\/staff-access$/, label: "صلاحيات الطاقم", anyOf: ["staff.view"], description: "دليل الطاقم وتعديل صلاحيات كل موظف بمراجعة وتدقيق." },
 { href: "/settings/ortho-privacy", label: "خصوصية التقويم", anyOf: ["staff.permissions.edit"], exact: true, description: "قواعد الخصوصية الدقيقة لوحدة تقويم الأسنان، وضع الإدخال الأعمى، والتفويض المقيّد." },
 { href: "/settings/laboratories", label: "دليل المختبرات", anyOf: ["clinical.laboratories.manage"], exact: true, description: "المختبرات وبيانات التواصل ومدة التسليم؛ الحسابات والعملة من شاشة الحسابات." },
 { href: "/settings/lab-pricing", label: "أسعار المختبرات", anyOf: ["finance.cost-prices.view", "finance.lab-prices.edit"], exact: true, description: "أسعار خدمات كل مختبر وتواريخ سريانها؛ الأسعار لمن يملك رؤية التكلفة فقط، والتعديل لمن يملك تعديل الأسعار." },
 { href: "/settings/lab-services", label: "خدمات المختبر", anyOf: ["clinical.lab.view"], exact: true, description: "دليل خدمات المختبر ومددها؛ الإضافة والتعديل لمن يملك تعديل أسعار المختبر. لا أسعار هنا." },
 { href: "/settings", label: "الإعدادات", anyOf: ["settings.view"], exact: true, description: "إعدادات العيادة والتشغيل والمالية؛ تعدّل ما تسمح به صلاحيتك فقط، وما للمالك يبقى للمالك." },
 { href: "/settings/appointment-services", exact: true, label: "خدمات المواعيد", anyOf: ["settings.view"], description: "أنواع المواعيد ومدتها؛ تعديل الإعدادات التشغيلية بإذن مستقل." },
 { href: "/settings/material-rates", exact: true, label: "نسب إهلاك المواد", anyOf: ["settings.view", "finance.cost-prices.view"], description: "عرض النسب عند اجتماع منحتي الإعدادات والتكلفة، والتعديل بإذن مستقل." },
 { href: "/settings/plan-templates", exact: true, label: "قوالب خطط العلاج", anyOf: ["clinical.plans.view"], description: "القوالب السريرية؛ التعديل من إعدادات التشغيل وفق الإذن وإصدار الإعداد." },
 { href: "/settings/service-materials", exact: true, label: "مواد الخدمات", anyOf: ["finance.cost-prices.view"], description: "قراءة ارتباطات المواد بالخدمات وفق منحة التكلفة؛ التعديل من الواجهة غير معتمد بعد." },
 { href: "/settings/backup", exact: true, label: "حالة النسخ الاحتياطي", anyOf: [], ownerOnly: true, description: "حالة السجل والتخزين للمالك الموثق؛ قراءة فقط دون تنزيل أو تنفيذ أو استعادة." },
 { href: "/settings/readiness", exact: true, label: "جاهزية التشغيل", anyOf: ["audit.view"], description: "فحص الإعدادات والتخزين والجاهزية بحسب صلاحية التدقيق؛ لا يشغّل النسخ أو الاستعادة." },
 { href: "/settings/audit", exact: true, label: "سجل التدقيق", anyOf: ["audit.view"], description: "قراءة سجل العمليات بالإسقاط المصرح؛ لا تعديل أو حذف مباشر للسجل." },
 { href: "/settings/history", exact: true, label: "سجل تغييرات الإعدادات", anyOf: ["audit.view"], description: "مراجعة التغييرات؛ استعادة قيمة فقط عند السماح بها من الخادم." },
 { href: "/account", exact: true, label: "حسابي", anyOf: [], authenticatedSelf: true, description: "تغيير كلمة مرور الحساب الخاص بك فقط؛ تسجيل دخول جديد مطلوب بعد الحفظ." },
 { href: "/settings/owner-setup", exact: true, label: "إعداد حساب المالك", anyOf: [], ownerOnly: true, description: "حالة الملكية الموثقة وربط المالك كطبيب؛ الهوية المختومة لا تعاد تهيئتها من الواجهة." },
 { href: "/settings/patient-numbering", pattern: /^\/settings\/patient-numbering$/, label: "ترقيم ملفات المرضى والأرشفة", anyOf: [], ownerOnly: true, description: "ضبط البادئة ورقم البداية للملفات الجديدة للمالك المحمي وحده." },
 { href: "/inventory", label: "المخزون", anyOf: ["inventory.references.view"], exact: true, description: "رصيد المخزن الحالي وتنبيهات حدّ الطلب والصلاحية وسجل الحركات بحسب صلاحيتك." },
 { href: "/inventory/review", label: "مراجعة تقييم المخزون", anyOf: ["inventory.costs.view"], exact: true, description: "تقييم المخزون الحالي بالعملة الأساسية وحالات التكلفة المعلومة والتقديرية والمجهولة." },
 { href: "/inventory/procurement", exact: true, label: "طلبات الشراء", anyOf: ["inventory.requests.view"], description: "طلب مواد جديدة ومتابعة طلباتك أو طلبات المركز بحسب صلاحيتك." },
 { href: "/inventory/procurement/review", exact: true, label: "اعتماد طلبات الشراء", anyOf: ["inventory.requests.approve"], description: "مراجعة قيم الطلبات واعتمادها أو رفضها باعتماد مستقل." },
 { href: "/inventory/procurement/operations", exact: true, label: "أوامر الشراء والاستلام", anyOf: ["inventory.orders.view"], description: "إصدار أوامر الموردين، الاستلام والفحص، الحجر، ومطابقة فواتير الموردين." },
 { href: "/inventory/custody", exact: true, label: "عهدة الأطباء", anyOf: ["inventory.custody.view"], description: "صرف المواد للعهدة، الاستلام، الاستهلاك، الجرد، التالف، والتسوية السنوية." },
 { href: "/inventory/procurement/setup", exact: true, label: "تهيئة المواد والمواقع", anyOf: ["inventory.references.view"], description: "المواد ووحدات العبوات ومواقع التخزين وحدود اعتماد المشتريات." },
]);
/** Whether the current grants and record scopes show this page (owner: every page). */
export function canonicalPageAllowed(page: CanonicalPage, capabilities: readonly string[] | undefined, isOwner: boolean | undefined, scopes: CanonicalRecordScopes = {}): boolean {
 if (page.href === "/my-work") { const a = canonicalMyWorkAccess(capabilities, isOwner, scopes); return a.schedule || a.referrals; }
 if (page.ownerOnly) return isOwner === true;
 if (page.href === "/executive") {
  const a = canonicalLeadershipAccess({role: scopes.role ?? "reception", isOwner, capabilities, patientScope: scopes.patientScope, appointmentScope: scopes.appointmentScope});
  return a.finance || a.day || a.lanes.length > 0 || a.lab || a.tasks || a.attendance || a.inventory;
 }
 if (["/finance/accounting", "/finance/debts", "/finance/parties", "/finance/parties/[id]", "/finance/reconciliation", "/finance/fx", "/finance/expense-categories", "/finance/services", "/finance/lab-accounting", "/finance/opening", "/finance/plans"].includes(page.href)) {
  const a=canonicalFinanceScreenAccess({role:scopes.role ?? "reception",isOwner,capabilities,patientScope:scopes.patientScope,linkedClinician:scopes.linkedClinician});
  if(page.href==="/finance/accounting") return a.accounting;
  if(page.href==="/finance/debts") return a.debt;
  if(page.href==="/finance/reconciliation") return a.reconciliation;
  if(page.href==="/finance/fx") return a.fx;
  if(page.href==="/finance/expense-categories") return a.expenseCategories;
  if(page.href==="/finance/services") return a.services;
  if(page.href==="/finance/lab-accounting") return a.labAccounting;
  if(page.href==="/finance/opening") return a.patientOpening || a.partyOpening;
  if(page.href==="/finance/plans") return a.installmentPlans;
  return a.parties;
 }
 if (page.href === "/settings/appointment-services" || page.href === "/settings/material-rates") {
  const a=canonicalSpecializedSettingsAccess(capabilities,isOwner);
  return page.href==="/settings/appointment-services"?a.appointmentRead:a.materialRead;
 }
 if (page.href === "/finance/reports") return isOwner === true || (typeof scopes.role === "string" && scopes.role !== "reception" && capabilities?.includes("reports.financial.view") === true);
 if (page.href === "/finance/commissions" || page.href === "/print/commission-statement/[id]") {
  return isOwner === true || capabilities?.includes("finance.commissions.view-all") === true
    || (scopes.linkedClinician === true && capabilities?.includes("finance.commissions.view-own") === true);
 }
 if (page.authenticatedSelf === true) return true;
 if (isOwner) return true;
 const granted = new Set(capabilities ?? []);
 if (page.anyOf.length > 0 && !page.anyOf.some(capability => granted.has(capability))) return false;
 if (page.record === "patient") return scopes.patientScope === "all" || (!page.wholeScope && scopes.patientScope === "own");
 if (page.record === "appointment") return scopes.appointmentScope === "all" || (!page.wholeScope && scopes.appointmentScope === "own");
 return page.anyOf.length > 0;
}
/** Navigation entries: allowed pages that are not parameterised. */
export function canonicalPagesFor(capabilities: readonly string[] | undefined, isOwner: boolean | undefined, scopes: CanonicalRecordScopes = {}): CanonicalPage[] {
 // Staff-only readers need a direct link; those with clinic settings use its familiar Users panel.
 const viaSettings = isOwner === true || capabilities?.includes("settings.view") === true;
 return CANONICAL_PAGES.filter(page => !page.pattern && !(viaSettings && page.href === "/settings/users") && canonicalPageAllowed(page, capabilities, isOwner, scopes));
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

/** Shared projection for settings cards, header links and other navigation
 * affordances. Absolute exact destinations only; it grants no server rights. */
export function canonicalDestinationAllowed(href: string, capabilities: readonly string[] | undefined, isOwner: boolean | undefined, scopes: CanonicalRecordScopes = {}): boolean {
 const page = canonicalPageFor(href);
 return page !== null && canonicalPageAllowed(page, capabilities, isOwner, scopes);
}
