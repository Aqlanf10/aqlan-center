/**
 * Claims v3 & Per-Account Binding Design Model (HANDOFF §5.5 Item B / B2).
 *
 * ISOLATED PURE DESIGN MODULE — MUST NOT be imported by live runtime routes until M4.
 * Captures and verifies all B2 invariants in pure TypeScript:
 * 1. Keeps every existing session anchor (`userId`, `username`, `role`, `credentialVersion`, `sessionId`)
 *    plus per-account `boundRegistryRevision` (independent of global registry counter).
 * 2. Global `registryRevision` remains for registry integrity & CAS, NOT for mass-invalidating
 *    unrelated staff sessions when a new account is created.
 * 3. Creating a new account produces a `pending` binding document with ZERO grants and `none`
 *    patient/appointment scopes until explicit Verified Owner confirmation — leaving no orphan
 *    subject or audit row.
 * 4. Deactivating and reactivating an account preserves `boundRegistryRevision` (does NOT retire
 *    the binding); only explicit owner re-binding, role change, or credential rotation bumps it.
 * 5. Rejecting v2 claims is allowed ONLY under an explicit coordinated transition state with a
 *    verified rollback mode (`dual_v2_v3` -> `v3_only`).
 */

import type { StaffAccessScope } from "./staff-modules";

export type ClaimsVersion = 2 | 3;

export type BindingLifecycleStatus = "pending" | "confirmed" | "inactive";

export type TransitionMode = "v2_only" | "dual_v2_v3" | "v3_only";

export interface ClaimsV2Payload {
  version: 2;
  userId: number;
  username: string;
  role: string;
  credentialVersion: string;
  globalRegistryRevision: number;
  expiresAt: number;
}

export interface ClaimsV3Payload {
  version: 3;
  sessionId: string;
  userId: number;
  username: string;
  role: string;
  credentialVersion: string;
  /** Per-account binding revision (B2) — immune to unrelated account creation. */
  boundRegistryRevision: number;
  issuedAt: number;
  expiresAt: number;
}

export type AnyStaffClaims = ClaimsV2Payload | ClaimsV3Payload;

export interface AccountBindingRecord {
  userId: number;
  username: string;
  role: string;
  credentialVersion: string;
  status: BindingLifecycleStatus;
  boundRegistryRevision: number;
  grants: readonly string[];
  patientScope: StaffAccessScope;
  appointmentScope: StaffAccessScope;
  ownerConfirmedAt: string | null;
  ownerConfirmedBy: number | null;
}

export interface RegistrySnapshotV3 {
  /** Global counter retained for registry integrity and CAS only. */
  globalRegistryRevision: number;
  transitionMode: TransitionMode;
  rollbackVerified: boolean;
  accounts: Readonly<Record<number, AccountBindingRecord>>;
  revokedSessionIds: ReadonlySet<string>;
}

export interface PendingAccountCreateInput {
  userId: number;
  username: string;
  role: string;
  credentialVersion: string;
}

/**
 * Creates a new pending account binding document without touching any other user's
 * `boundRegistryRevision`. Grants are strictly empty and scopes are strictly `"none"`
 * until explicit Verified Owner confirmation.
 */
export function createPendingAccountBinding(
  registry: RegistrySnapshotV3,
  input: PendingAccountCreateInput,
): { registry: RegistrySnapshotV3; account: AccountBindingRecord } {
  if (registry.accounts[input.userId]) {
    throw new Error("account_already_exists");
  }
  const nextGlobalRevision = registry.globalRegistryRevision + 1;
  const account: AccountBindingRecord = {
    userId: input.userId,
    username: input.username,
    role: input.role,
    credentialVersion: input.credentialVersion,
    status: "pending",
    boundRegistryRevision: nextGlobalRevision,
    grants: [],
    patientScope: "none",
    appointmentScope: "none",
    ownerConfirmedAt: null,
    ownerConfirmedBy: null,
  };
  return {
    registry: {
      ...registry,
      globalRegistryRevision: nextGlobalRevision,
      accounts: {
        ...registry.accounts,
        [input.userId]: account,
      },
    },
    account,
  };
}

/**
 * Explicit Verified Owner confirmation transitions a `pending` document to `confirmed`
 * and assigns the owner-approved initial grants & scopes.
 */
export function confirmPendingAccountBinding(
  registry: RegistrySnapshotV3,
  input: {
    userId: number;
    ownerUserId: number;
    isVerifiedOwner: boolean;
    grants: readonly string[];
    patientScope: StaffAccessScope;
    appointmentScope: StaffAccessScope;
    confirmedAt: string;
  },
): RegistrySnapshotV3 {
  if (!input.isVerifiedOwner) {
    throw new Error("owner_confirmation_required");
  }
  const existing = registry.accounts[input.userId];
  if (!existing || existing.status !== "pending") {
    throw new Error("binding_not_pending");
  }
  const updated: AccountBindingRecord = {
    ...existing,
    status: "confirmed",
    grants: [...input.grants],
    patientScope: input.patientScope,
    appointmentScope: input.appointmentScope,
    ownerConfirmedAt: input.confirmedAt,
    ownerConfirmedBy: input.ownerUserId,
  };
  return {
    ...registry,
    accounts: {
      ...registry.accounts,
      [input.userId]: updated,
    },
  };
}

/**
 * Deactivating or reactivating an account changes `status` ONLY — it preserves
 * `boundRegistryRevision` (does NOT retire the account binding).
 */
export function setAccountActiveLifecycle(
  registry: RegistrySnapshotV3,
  userId: number,
  active: boolean,
): RegistrySnapshotV3 {
  const existing = registry.accounts[userId];
  if (!existing) throw new Error("account_not_found");
  if (existing.status === "pending") {
    throw new Error("cannot_toggle_pending_before_owner_confirmation");
  }
  return {
    ...registry,
    accounts: {
      ...registry.accounts,
      [userId]: {
        ...existing,
        status: active ? "confirmed" : "inactive",
        // boundRegistryRevision intentionally preserved!
      },
    },
  };
}

/**
 * Coordinated transition from v2 to v3. Rejecting v2 (`v3_only`) is refused unless
 * rollback verification has been explicitly completed.
 */
export function transitionClaimsMode(
  registry: RegistrySnapshotV3,
  nextMode: TransitionMode,
): { ok: true; registry: RegistrySnapshotV3 } | { ok: false; code: string } {
  if (nextMode === "v3_only" && !registry.rollbackVerified) {
    return { ok: false, code: "rollback_verification_required_before_v3_only" };
  }
  if (nextMode === "v3_only" && registry.transitionMode === "v2_only") {
    return { ok: false, code: "must_pass_through_dual_v2_v3_first" };
  }
  return {
    ok: true,
    registry: {
      ...registry,
      transitionMode: nextMode,
    },
  };
}

export type ClaimsVerifyResult =
  | { ok: true; account: AccountBindingRecord }
  | { ok: false; code: string };

/**
 * Verifies a v2 or v3 claim against the per-account binding snapshot.
 */
export function verifyClaimsAgainstRegistry(
  claims: AnyStaffClaims,
  registry: RegistrySnapshotV3,
  nowMs: number,
): ClaimsVerifyResult {
  if (claims.expiresAt <= nowMs) {
    return { ok: false, code: "token_expired" };
  }
  const account = registry.accounts[claims.userId];
  if (!account) {
    return { ok: false, code: "account_not_found" };
  }
  if (account.status === "pending") {
    return { ok: false, code: "account_pending_owner_confirmation" };
  }
  if (account.status !== "confirmed") {
    return { ok: false, code: "account_inactive" };
  }
  if (
    account.username !== claims.username ||
    account.role !== claims.role ||
    account.credentialVersion !== claims.credentialVersion
  ) {
    return { ok: false, code: "anchor_mismatch" };
  }

  if (claims.version === 2) {
    if (registry.transitionMode === "v3_only") {
      return { ok: false, code: "v2_claims_retired" };
    }
    if (claims.globalRegistryRevision !== registry.globalRegistryRevision) {
      return { ok: false, code: "v2_global_revision_stale" };
    }
    return { ok: true, account };
  }

  // Claims v3
  if (registry.transitionMode === "v2_only") {
    return { ok: false, code: "v3_not_yet_enabled" };
  }
  if (registry.revokedSessionIds.has(claims.sessionId)) {
    return { ok: false, code: "session_revoked" };
  }
  if (claims.boundRegistryRevision !== account.boundRegistryRevision) {
    return { ok: false, code: "bound_registry_revision_mismatch" };
  }
  return { ok: true, account };
}
