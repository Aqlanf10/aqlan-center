# سجلّ القبول الشامل (QA Acceptance Ledger) — PR #54 (`Aqlanf10/aqlan-center`)

- **المستودع والفرع:** `Aqlanf10/aqlan-center` — `integration/studio-baseline-full-governance-20261204` (PR [#54](https://github.com/Aqlanf10/aqlan-center/pull/54))
- **نطاق البيانات:** اختبارات اصطناعية ومعزولة فقط على PostgreSQL 18 (`SYN-` / `canon-`). **لم يتم إدخال أي بيانات طاقم حقيقية** (`QA-16` و`QA-17` مخصّصان حصريًا لإدخال المالك يدويًا).

---

## 1) البنود المغلقة برمجيًا ومعماريًا مع إثباتات الاختبار (Code + PostgreSQL 18 Verified)

| البند | الملخص | الملفات الأساسية | إثبات الاختبار |
| --- | --- | --- | --- |
| `QA-02` | إلغاء إجبار الراتب عند نوع التعاقد `unspecified` أو `commission` في نافذة التسجيل الموحّد | `components/hr/UnifiedOnboardingModal.tsx`، `lib/hr-unified-onboarding.ts` | `__tests__/qa-fixes-contracts-reports-commissions.test.ts`، `__tests__/postgres/qa-acceptance-print-contracts-reports.test.ts` |
| `QA-03` / `B2` | إنشاء حساب دخول لموظف/طبيب بعد ختم الهوية الموحّدة (`ready`) بمعاملة ذرية وحماية المالك (`protected_owner_immutable`) | `lib/hr-unified-onboarding.ts`، `app/api/hr/onboarding/route.ts` | `__tests__/postgres/hr-b2-ready-account-onboarding.test.ts` |
| `QA-04` | استبعاد الملاحق المسودة/تحت المراجعة/المنتهية من طباعة العقد الرسمي وتمييز الملاحق المستقبلية وعزل المسير عنها | `lib/hr-contracts-attendance-shared.ts`، `app/print/hr/contracts/[id]/page.tsx` | `__tests__/qa-fixes-contracts-reports-commissions.test.ts`، `__tests__/postgres/qa-acceptance-print-contracts-reports.test.ts` |
| `QA-05` | توحيد قراءة سياسة العمولة الفعلية (`40%`) وحفظ لقطة `commissionPolicySnapshot` غير قابلة للتعديل الرجعي على العقود | `lib/doctor-commission-policy-view.ts`، `lib/hr-contracts-attendance.ts` | `__tests__/qa-fixes-contracts-reports-commissions.test.ts`، `__tests__/postgres/qa-acceptance-print-contracts-reports.test.ts` |
| `QA-06` | مصفوفة الخصوصية للأدوار السبعة بأرقام مالية غير صفرية وعزل صور المرضى وإجماليات العيادة عن دفتر المريض الفردي | `lib/canonical-print-reads.ts`، `lib/canonical-record-reads.ts` | `__tests__/qa-fixes-print-canonical-auth.test.tsx`، `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts` |
| `QA-07` | فصل العقود السارية اليوم عن العقود المعتمدة المستقبلية والمسودات والمنتهية في تقارير الموارد البشرية (ومراعاة سلة المالك) | `lib/hr-payroll.ts`، `components/hr/ReportsPanel.tsx` | `__tests__/postgres/qa-acceptance-print-contracts-reports.test.ts`، `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts` |
| `QA-08` | حذف حقل `payrollSummaryByCurrency` عند غياب `hr.payroll.manage` (قاعدة المالك `6615124926`) وعرض `«غير متاح»` بدل `0` في الواجهة وCSV | `lib/hr-payroll.ts`، `components/hr/ReportsPanel.tsx` | `__tests__/qa-fixes-contracts-reports-commissions.test.ts`، `__tests__/hr-tasks-canonical.test.ts` |
| `QA-09..QA-13` / `NEW-04` / `NEW-05` | فصل المسمّى الوظيفي عن عنوان العقد والوصف الوظيفي، وفصل تاريخ التوقيع (`«غير مسجّل»`) عن بداية السريان، ووحدة ساعات العمل الأسبوعية، وقوالب التصنيف السريعة الخمسة دون اختراع بنود أو رواتب تلقائية | `components/hr/ContractsPanel.tsx`، `app/print/hr/contracts/[id]/page.tsx`، `lib/hr-contracts-attendance-shared.ts` | `__tests__/qa-fixes-contracts-reports-commissions.test.ts`، `__tests__/postgres/hr-payroll-journey.test.ts` |
| `QA-14` | سلة محذوفات المالك المحمي واستعادة خلال 30 يومًا بنفس المعرّف الأصلي والروابط، مع معاينة الأثر وسجل تدقيق، وبلا مسح تلقائي، وتوجيه العقود المعتمدة والسجلات المالية إلى الأرشيف/إنهاء الخدمة | `lib/owner-hr-trash.ts`، `lib/owner-hr-trash-sql.ts`، `app/api/owner/hr-trash/route.ts`، `components/hr/OwnerTrashModal.tsx` | `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts` |
| `QA-15` / `NEW-02` | مسار وبطاقة مخصّصة للمالك المحمي وحده لربط حسابه بجهة طبيب وملف موارد بشرية واحد بالمعرّف الصريح مع CAS ومنع التكرار ودون إضعاف `protected_owner_immutable` أو افتراض عمولة/راتب | `lib/owner-self-clinician-binding.ts`، `app/api/owner/self-clinician-binding/route.ts`، `components/settings/OwnerSelfClinicianBindingCard.tsx`، `app/settings/owner-setup/page.tsx` | `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts` |
| `QA-18` | دورة الفاتورة المرتبطة بطبيب والتحصيل وكشف المغادرة/الحساب مع حجب الإجماليات والمدفوعات لغير المخوّل وهوية المركز | `lib/canonical-print-reads.ts`، `app/print/walkout/[id]/page.tsx` | `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts`، `__tests__/postgres/canonical-finance-writes.test.ts` |
| `QA-19` / `QA-22` | احتساب مسير الرواتب ونسب الأطباء على التحصيل مع خصم تكلفة المعمل (`deductLabCost`) وعزل تسعير المعمل وفصل المحاسب عن المعتمد | `lib/hr-payroll.ts`، `lib/canonical-print-reads.ts` | `__tests__/postgres/qa-owner-clinician-trash-and-operations.test.ts`، `__tests__/postgres/hr-payroll-journey.test.ts` |
| `QA-21` / `QA-24` | عدم ازدواج احتساب الدفعة المقدمة للمورّد (`P21`)، واستيراد البيانات التاريخية بلا تكرار (`P33`)، وسلامة هجرات PostgreSQL 18 | `lib/supplier-payments.ts`، `lib/historical-import.ts`، `migrations/` | بوابات `postgres` و`schema-contract` و`Insurance Staging Verification` في GitHub Actions |
| `QA-23` / `NEW-03` | منع تعطل `/staff-access` في الوضع القديم وإظهار لوحة مقارنة التعارض عند `HTTP 409` دون فقد التعديلات المحلية | `components/staff/StaffGovernanceWorkspace.tsx`، `lib/staff-governance-helpers.ts` | `__tests__/qa-fixes-staff-governance.test.ts` |
| `QA-25` | حفظ قسم الاستبيان بعد اختيار `«لا يوجد»` دون الرجوع إلى الصفحة الأولى على الجوال وسطح المكتب، وتوسيع وتسهيل نموذج الشدّات داخل وحدة التقويم الموحّدة | `components/orthocore/PatientWorkspace.tsx`، `components/orthocore/tabs/QuestionnaireTab.tsx`، `components/PatientOrtho.tsx`، `components/orthocore/tabs/SessionsTab.tsx` | `__tests__/qa-ortho-questionnaire-adjustments.test.tsx`، `__tests__/ortho-adjustment-wire-defaults.test.tsx` |
| `NEW-01` / `QA-28` | توحيد مسارات الطباعة الـ19 المتبقية مع الجلسات الموحّدة (`REPEATABLE READ READ ONLY`) وحجب الحقول المالية والخاصة حسب الصلاحية | `lib/canonical-print-reads.ts`، `app/print/**/page.tsx` | `__tests__/qa-fixes-print-canonical-auth.test.tsx`، `__tests__/postgres/qa-acceptance-print-contracts-reports.test.ts` |
| `NEW-06` / `QA-27` / `QA-29` | استجابة الجوال (`360px`/`390px`) وهامش أمان شريط التنقل السفلي، ولوحة القيادة التنفيذية مع عزل الأرقام المالية لغير المخوّل | `app/page.tsx`، `components/AppShell.tsx`، `lib/canonical-reports-audit-executive.ts` | `__tests__/executive-canonical-projection.test.ts` |

---

## 2) البنود التشغيلية/اليدوية المحجوزة لقرار المالك (لا تُنفّذ تلقائيًا من الكود)

1. **`QA-16` و`QA-17` (إدخال وربط الطاقم الفعلي في التجريبي):**
   - **محجوز بالكامل للمالك يدويًا** بناءً على توجيهه الصريح؛ لم يتم إدخال أي اسم أو حساب طاقم حقيقي في الكود أو الهجرات أو القاعدة.
2. **`QA-01` (ترقيم ملفات المرضى على قاعدة التجريبي المنشورة `lineage_5b8b1fb2c4f90bd02e3fb45e`):**
   - موثّق بالكامل بالقراءة فقط: بقي قفل `STUDIO_NUMBERING_SOURCE_MISSING` مصونًا دون اختلاق `patient-numbering-state.json` أو تخمين `7000`/`7005`، بانتظار قرار المالك بشأن قاعدة الفحص النظيفة المعزولة.
3. **`QA-20` (سياسة خصم التأخير والغياب وجزاءات الدوام):**
   - قرار سياسة تشغيلية من المالك لتحديد معدلات الجزاءات وفترة السماح الرسمية قبل اعتمادها في إعدادات الموارد البشرية.
