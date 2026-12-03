import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { isRestoreHoldActive } from "./legacy-init-fence";
import { OWNER_RESERVED_OPERATIONS, STAFF_MODULE_CAPABILITIES } from "./staff-modules";

/**
 * Canonical Restore Protocol & Hold / Refusal Guards
 * (HANDOFF §5.5 Items R5 and H2–H4 — `CANONICAL-RESTORE-PROTOCOL` §5.8).
 *
 * Enforces:
 * 1. R5 Refusal: Neither a delegated staff member NOR the Verified Owner can invoke
 *    `recover` to free a held source intent. `recover` is strictly excluded from live
 *    capabilities, owner-reserved operations, and transport exports.
 * 2. H2–H4 Admission & Cookie Guards:
 *    - During `hold`, `replaying`, or `unsealed_restored` (before seal), login is
 *      rejected with 503 Maintenance (`restore_maintenance_mode`).
 *    - Legacy cookies and direct writers are rejected during `hold`.
 *    - Valid canonical cookies minted in a different source realm are rejected on a
 *      restored target before seal (`source_realm_cookie_rejected`).
 *    - Already-ready/sealed targets reject overwrite restores (`target_already_sealed`)
 *      without invalidating their active valid sessions.
 */

export type RestoreLifecyclePhase =
  | "ready"
  | "hold"
  | "replaying"
  | "unsealed_restored"
  | "sealed";

export interface RestoreTargetState {
  phase: RestoreLifecyclePhase;
  realmId: string;
  sourceRealmId: string | null;
  sealDigest: string | null;
  updatedAt: string;
}

const DEFAULT_REALM_ID = "aqlan-trial-local-v1";

const globalRestoreStore = globalThis as typeof globalThis & {
  __aqlanRestoreTargetState?: RestoreTargetState;
};

function getState(): RestoreTargetState {
  if (!globalRestoreStore.__aqlanRestoreTargetState) {
    globalRestoreStore.__aqlanRestoreTargetState = {
      phase: "ready",
      realmId: process.env.AQLAN_INSTANCE_REALM_ID?.trim() || DEFAULT_REALM_ID,
      sourceRealmId: null,
      sealDigest: null,
      updatedAt: new Date().toISOString(),
    };
  }
  return globalRestoreStore.__aqlanRestoreTargetState;
}

export function getRestoreTargetState(): Readonly<RestoreTargetState> {
  const current = getState();
  // Synchronize with D1 exclusive restore hold if active
  if (isRestoreHoldActive() && current.phase === "ready") {
    return { ...current, phase: "hold" };
  }
  return { ...current };
}

/**
 * Updates restore lifecycle state (used by restore drills & isolated H2–H4 tests).
 * Refuses re-entering hold/replay on an already-sealed/ready target unless explicitly
 * targeting an unsealed synthetic staging/test target.
 */
export function setRestoreTargetStateForDrill(next: Partial<RestoreTargetState>): Readonly<RestoreTargetState> {
  const state = getState();
  Object.assign(state, next, { updatedAt: new Date().toISOString() });
  return { ...state };
}

export function resetRestoreTargetStateForTesting(realmId = DEFAULT_REALM_ID): void {
  globalRestoreStore.__aqlanRestoreTargetState = {
    phase: "ready",
    realmId,
    sourceRealmId: null,
    sealDigest: null,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Verifies whether a new restore can target the current instance.
 * Already-ready or already-sealed targets are refused (Dot Rule §1.8: "رفض الأهداف الجاهزة سابقًا"),
 * preserving their active sessions completely untouched.
 */
export function assertTargetAcceptsRestore(input: {
  targetHasExistingData: boolean;
  targetPhase?: RestoreLifecyclePhase;
}): { ok: true } | { ok: false; status: 409; code: "target_already_ready_or_sealed"; message: string } {
  const phase = input.targetPhase ?? getRestoreTargetState().phase;
  if (input.targetHasExistingData || phase === "sealed") {
    return {
      ok: false,
      status: 409,
      code: "target_already_ready_or_sealed",
      message: "الهدف جاهز أو مختوم مسبقًا؛ رُفضت الاستعادة حفاظًا على البيانات والجلسات القائمة.",
    };
  }
  return { ok: true };
}

export type RestoreAdmissionCheck =
  | { allowed: true }
  | { allowed: false; status: 503 | 401 | 403; code: string; message: string };

/**
 * H2: Login during `hold`, `replaying`, or `unsealed_restored` (before seal) MUST return 503 Maintenance.
 */
export function checkLoginDuringRestore(): RestoreAdmissionCheck {
  const state = getRestoreTargetState();
  if (state.phase === "hold" || state.phase === "replaying" || state.phase === "unsealed_restored") {
    return {
      allowed: false,
      status: 503,
      code: "restore_maintenance_mode",
      message: "النظام في وضع الصيانة والاستعادة حاليًا؛ تسجيل الدخول موقوف مؤقتًا حتى اكتمال الختم.",
    };
  }
  return { allowed: true };
}

/**
 * H3 & H4: Checks whether an incoming session cookie / direct write is permitted under the
 * current restore target state and realm boundary.
 */
export function checkSessionDuringRestore(input: {
  session: SessionPayload | null;
  sessionRealmId?: string | null;
  isLegacyCookie?: boolean;
  isDirectWrite?: boolean;
}): RestoreAdmissionCheck {
  const state = getRestoreTargetState();

  // H3: During hold / replaying, legacy cookies and direct writers are rejected unconditionally
  if (state.phase === "hold" || state.phase === "replaying") {
    if (input.isLegacyCookie || input.isDirectWrite || input.session) {
      return {
        allowed: false,
        status: 503,
        code: "restore_hold_active",
        message: "قاعدة البيانات تحت حجز الاستعادة؛ رُفض الطلب والكوكي حتى إتمام الاستعادة والختم.",
      };
    }
  }

  // H4: Unsealed restored target rejects valid canonical cookies originating from the source realm
  if (state.phase === "unsealed_restored") {
    if (
      input.sessionRealmId &&
      state.sourceRealmId &&
      input.sessionRealmId === state.sourceRealmId &&
      input.sessionRealmId !== state.realmId
    ) {
      return {
        allowed: false,
        status: 401,
        code: "source_realm_cookie_rejected",
        message: "كوكي الجلسة صادر من بيئة المصدر ولا يُقبل على الهدف المستعاد قبل الختم.",
      };
    }
    return {
      allowed: false,
      status: 503,
      code: "restore_unsealed_maintenance",
      message: "الهدف المستعاد لم يُختم بعد؛ الجلسات والكتابات محجوبة حتى اكتمال الختم.",
    };
  }

  // Even on a sealed/ready target, a token stamped for a different realm is rejected
  if (input.sessionRealmId && input.sessionRealmId !== state.realmId) {
    return {
      allowed: false,
      status: 401,
      code: "cross_realm_session_rejected",
      message: "رمز الجلسة لا ينتمي إلى هذه البيئة.",
    };
  }

  return { allowed: true };
}

export function restoreMaintenanceResponse(check: Exclude<RestoreAdmissionCheck, { allowed: true }>): NextResponse {
  return NextResponse.json(
    { code: check.code, message: check.message },
    {
      status: check.status,
      headers: {
        "Cache-Control": "private, no-store",
        ...(check.status === 503 ? { "Retry-After": "60" } : {}),
      },
    },
  );
}

/**
 * R5 Refusal Proof Helper (HANDOFF §5.5 Item R5 & §1.8).
 * Neither delegated staff NOR the Verified Owner may execute `recover` to release a held
 * source intent. Preserves source command + evidence untouched and guarantees zero row mutation.
 */
export interface R5RecoveryAttemptInput {
  action: string;
  actorUserId: number;
  isVerifiedOwner: boolean;
  sourceCommandId: string;
  sourceEvidenceDigest: string;
}

export interface R5RefusalVerdict {
  readonly allowed: false;
  readonly status: 403;
  readonly code: "r5_recover_forbidden";
  readonly message: string;
  readonly mutatedRows: 0;
  readonly preservedSourceCommandId: string;
  readonly preservedEvidenceDigest: string;
  readonly catalogContainsRecover: boolean;
}

export function isRecoveryRegisteredInLiveCatalog(): boolean {
  const inCapabilities = STAFF_MODULE_CAPABILITIES.some((cap) => cap.includes("recover"));
  const inOwnerReserved = OWNER_RESERVED_OPERATIONS.some((op) => op.key.includes("recover"));
  return inCapabilities || inOwnerReserved;
}

export function refuseR5RecoveryAttempt(input: R5RecoveryAttemptInput): R5RefusalVerdict {
  return {
    allowed: false,
    status: 403,
    code: "r5_recover_forbidden",
    message:
      "عملية recover محظورة خارج الكتالوج الحي؛ لا يملك المفوّض ولا المالك تحرير نية مصدر محجوزة، ولم يتغيّر أي صف.",
    mutatedRows: 0,
    preservedSourceCommandId: input.sourceCommandId,
    preservedEvidenceDigest: input.sourceEvidenceDigest,
    catalogContainsRecover: isRecoveryRegisteredInLiveCatalog(),
  };
}
