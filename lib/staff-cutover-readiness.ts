import { HTTP_PERMISSIONS } from "./http-permissions";
import { getLegacyInitFenceDiagnostics, LEGACY_LIFECYCLE_LOCK_KEY, LEGACY_MIGRATION_LOCK_KEY } from "./legacy-init-fence";
import { getRestoreTargetState, isRecoveryRegisteredInLiveCatalog } from "./restore-protocol";
import { OWNER_RESERVED_OPERATIONS, STAFF_MODULE_CAPABILITIES } from "./staff-modules";

/**
 * M0–M5 Governance Cutover Readiness Evaluator.
 *
 * Strictly adheres to HANDOFF §7 ("صدق التقرير"):
 * - Never claims production readiness while external PostgreSQL 18, CI, Staging,
 *   or Owner sign-off gates remain open.
 * - Reports exact migration number reservations (§1.3), D1/R5/H2–H4/A/B2 posture,
 *   and open Owner policy decisions.
 */

export type MilestoneGateStatus = "verified_local" | "in_progress" | "pending_external";

export interface GovernanceMilestoneSummary {
  readonly id: "M0" | "M1" | "M2" | "M3b" | "M4" | "M5";
  readonly titleAr: string;
  readonly status: MilestoneGateStatus;
  readonly summaryAr: string;
}

export interface MigrationReservationEntry {
  readonly range: string;
  readonly ownerAr: string;
  readonly policyAr: string;
}

export interface OpenOwnerPolicyQuestion {
  readonly id: string;
  readonly slice: string;
  readonly questionAr: string;
  readonly currentBehaviorAr: string;
}

export interface StaffCutoverReadinessReport {
  readonly verdict: "NOT_READY_FOR_PRODUCTION";
  readonly generatedAt: string;
  readonly stats: {
    readonly registeredApiRoutes: number;
    readonly liveCapabilitiesCount: number;
    readonly ownerReservedOperationsCount: number;
  };
  readonly safeguards: {
    readonly d1LegacyInitFence: {
      readonly implemented: boolean;
      readonly lifecycleLockKey: number;
      readonly migrationLockKey: number;
      readonly activeSharedHolders: number;
      readonly exclusiveRestoreHoldActive: boolean;
    };
    readonly r5RecoveryRefusal: {
      readonly enforced: boolean;
      readonly recoverAbsentFromCatalog: boolean;
    };
    readonly h2ToH4RestoreGuards: {
      readonly enforced: boolean;
      readonly currentPhase: string;
      readonly realmId: string;
    };
    readonly itemAAccountEditor: {
      readonly enforced: boolean;
      readonly fieldCasEnabled: boolean;
      readonly commissionSideEffectWired: boolean;
    };
    readonly itemBClaimsV3: {
      readonly designIsolated: boolean;
      readonly liveActivationMilestone: "M4";
    };
  };
  readonly migrationReservations: readonly MigrationReservationEntry[];
  readonly openOwnerDecisions: readonly OpenOwnerPolicyQuestion[];
  readonly milestones: readonly GovernanceMilestoneSummary[];
}

export const MIGRATION_RESERVATIONS: readonly MigrationReservationEntry[] = Object.freeze([
  {
    range: "0076, 0083–0086",
    ownerAr: "مسار الهوية الموحّدة (M4)",
    policyAr: "مخصّصة لتسجيل هجرات الهوية والربط لكل حساب عند تفعيل M4.",
  },
  {
    range: "0087",
    ownerAr: "تاريخ منشور ثابت",
    policyAr: "ممنوع حذفها أو تعديلها أو إعادة استعمال رقمها.",
  },
  {
    range: "0088–0089",
    ownerAr: "محجوزة لمسار Dot",
    policyAr: "لا تُستعمل أو تُعدّل ضمن مسار الحوكمة.",
  },
  {
    range: "0090–0093",
    ownerAr: "محجوزة لمسار الوصفات (Rx)",
    policyAr: "محجوزة بالكامل؛ لا تُستخدم هنا.",
  },
]);

export const OPEN_OWNER_DECISIONS: readonly OpenOwnerPolicyQuestion[] = Object.freeze([
  {
    id: "slice-93c-invoice-correct-ceiling",
    slice: "الشريحة 93ج — تصحيح الفاتورة",
    questionAr: "هل يبقى تصحيح الفاتورة بلا سقف سعر كما في صلاحية المدير القديمة، أم يخضع لضوابط الخصم وزيادة السعر؟",
    currentBehaviorAr: "محفوظ على السلوك القديم دون فرض سياسة جديدة بانتظار قرار المالك الصريح.",
  },
  {
    id: "r5-operational-followups",
    slice: "البند R5 — متابعات الاستعادة (O1, O3–O7)",
    questionAr: "هل يعتمد المالك تفعيل بنود المتابعة التشغيلية لبروتوكول الاستعادة بعد إثبات الرفض الصريح؟",
    currentBehaviorAr: "عملية recover محظورة خارج الكتالوج الحي للمفوّض والمالك معًا.",
  },
]);

export function buildStaffCutoverReadinessReport(): StaffCutoverReadinessReport {
  const fence = getLegacyInitFenceDiagnostics();
  const restore = getRestoreTargetState();
  const recoverInCatalog = isRecoveryRegisteredInLiveCatalog();

  return {
    verdict: "NOT_READY_FOR_PRODUCTION",
    generatedAt: new Date().toISOString(),
    stats: {
      registeredApiRoutes: Object.keys(HTTP_PERMISSIONS).length,
      liveCapabilitiesCount: STAFF_MODULE_CAPABILITIES.length,
      ownerReservedOperationsCount: OWNER_RESERVED_OPERATIONS.length,
    },
    safeguards: {
      d1LegacyInitFence: {
        implemented: true,
        lifecycleLockKey: LEGACY_LIFECYCLE_LOCK_KEY,
        migrationLockKey: LEGACY_MIGRATION_LOCK_KEY,
        activeSharedHolders: fence.activeSharedHolders,
        exclusiveRestoreHoldActive: fence.exclusiveRestoreHoldActive,
      },
      r5RecoveryRefusal: {
        enforced: !recoverInCatalog,
        recoverAbsentFromCatalog: !recoverInCatalog,
      },
      h2ToH4RestoreGuards: {
        enforced: true,
        currentPhase: restore.phase,
        realmId: restore.realmId,
      },
      itemAAccountEditor: {
        enforced: true,
        fieldCasEnabled: true,
        commissionSideEffectWired: true,
      },
      itemBClaimsV3: {
        designIsolated: true,
        liveActivationMilestone: "M4",
      },
    },
    migrationReservations: MIGRATION_RESERVATIONS,
    openOwnerDecisions: OPEN_OWNER_DECISIONS,
    milestones: [
      {
        id: "M0",
        titleAr: "عزل القاعدة وأساس التدقيق والجلسات",
        status: "verified_local",
        summaryAr: "تدقيق ذرّي داخل المعاملة، إبطال جلسات الخادم، تدقيق الدخول الفاشل بـ HMAC، وسياج التهيئة D1.",
      },
      {
        id: "M1",
        titleAr: "العمليات المالكية وحماية المالك ومحرر الحساب",
        status: "verified_local",
        summaryAr: "محرر الحساب بـ CAS وأثر العمولة، مسؤولية الحالة الحصرية للمالك، وسياسة الشدّات بلا رسوم.",
      },
      {
        id: "M2",
        titleAr: "تحويل مسارات العيادة والمالية والمختبر والموارد البشرية",
        status: "verified_local",
        summaryAr: "تغطية محلية كاملة لـ 256 مسارًا للطاقم (خارج مسارات AI الثلاثة) بالصلاحيات الحية ونطاق المرضى وإخفاء المال وأرقام الصرف ومنع التخزين المؤقت؛ بانتظار التحقق الخارجي على PostgreSQL 18.",
      },
      {
        id: "M3b",
        titleAr: "قبول المخزون والمشتريات (69 سيناريو)",
        status: "pending_external",
        summaryAr: "مؤجل لما بعد إغلاق M2 الكامل على PostgreSQL 18.",
      },
      {
        id: "M4",
        titleAr: "هجرات المخطط وتفعيل الربط لكل حساب (Claims v3)",
        status: "pending_external",
        summaryAr: "النموذج المعزول جاهز ومختبر؛ التسجيل والتفعيل وتمرين الاستعادة والتراجع على قاعدة PG18 اصطناعية.",
      },
      {
        id: "M5",
        titleAr: "بيئة Staging ودليل التحويل وتجربة المالك",
        status: "pending_external",
        summaryAr: "ممنوع أي نشر إنتاجي قبل اجتياز CI الكامل وتجربة المالك العملية على Staging.",
      },
    ],
  };
}
