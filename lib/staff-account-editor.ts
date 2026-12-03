import type { SessionPayload } from "./auth";
import type { DbClient, DbPool } from "./db";
import { ROLES, type Role } from "./roles";
import { revokeAllUserSessions } from "./session-revocation";
import { insertAuditRowOn, withGovernanceTransaction } from "./staff-governance";
import { loadUserStaffAccessById, type LiveStaffAccessSnapshot } from "./staff-access-server";

/**
 * Staff Account Editor (HANDOFF §5.5 Item A — `CANONICAL_ACCOUNT_WRITES.md`).
 *
 * Key governance invariants enforced here:
 * 1. Separate administrative target loader (`loadAdministrativeTargetState`) that reads
 *    inactive targets too, without weakening live session admission.
 * 2. Strict field allowlist (`displayName`, `isActive`, `role`, `partyId`): ANY unknown
 *    or disallowed field rejects the ENTIRE batch (400). No `forcePasswordChange`.
 * 3. Field-level CAS (`expectedState`) on the account fields themselves (not just permission version).
 * 4. Exact lock & authority order: lock actor & target `FOR UPDATE` in ascending ID order ->
 *    re-verify actor live session & authority AFTER lock -> load target state -> validate ->
 *    apply UPDATE -> write atomic `audit_log` (no secrets/hashes) -> COMMIT -> revoke target sessions.
 * 5. Verified Owner protection, self-deactivation/self-role-change block, owner-only `role` &
 *    `partyId` (clinician link), no implicit permission grants from role title alone.
 */

export const ALLOWED_ACCOUNT_PATCH_FIELDS = ["displayName", "isActive", "role", "partyId"] as const;
export type AllowedAccountPatchField = (typeof ALLOWED_ACCOUNT_PATCH_FIELDS)[number];

const ALLOWED_FIELD_SET = new Set<string>(ALLOWED_ACCOUNT_PATCH_FIELDS);
const VALID_ROLE_SET = new Set<string>(ROLES);

export interface AdministrativeTargetAccountState {
  userId: number;
  username: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  partyId: number | null;
  isOwner: boolean;
  hasDelegation: boolean;
}

export interface StaffAccountExpectedState {
  displayName: string;
  isActive: boolean;
  role: Role;
  partyId: number | null;
}

export interface StaffAccountPatchChanges {
  displayName?: string;
  isActive?: boolean;
  role?: Role;
  partyId?: number | null;
}

export type StaffAccountValidationResult =
  | {
      ok: true;
      changes: StaffAccountPatchChanges;
      changedFields: AllowedAccountPatchField[];
      reason: string | null;
      requiresSessionRevocation: boolean;
    }
  | {
      ok: false;
      status: 400 | 403 | 409;
      code: string;
      message: string;
      disallowedFields?: string[];
      current?: StaffAccountExpectedState;
    };

/**
 * Loads the administrative target state even when `is_active = false`.
 * Kept completely separate from live session/actor authentication.
 */
export async function loadAdministrativeTargetState(
  client: Pick<DbClient, "query">,
  targetUserId: number,
): Promise<AdministrativeTargetAccountState | null> {
  const snapshot = await loadUserStaffAccessById(targetUserId, client as DbClient);
  if (!snapshot) return null;
  return {
    userId: snapshot.userId,
    username: snapshot.username,
    displayName: snapshot.displayName,
    role: snapshot.role,
    isActive: snapshot.isActive,
    partyId: snapshot.partyId,
    isOwner: snapshot.isOwner,
    hasDelegation: snapshot.effective["staff.permissions.edit"] === true,
  };
}

/**
 * Pure validation function for staff account edits.
 * Rejects the ENTIRE batch on any disallowed/unknown field, enforces field-level CAS,
 * owner-only fields, protected owner, self-modification blocks, and delegated manager bounds.
 */
export function validateStaffAccountChange(input: {
  actor: Pick<LiveStaffAccessSnapshot, "userId" | "isOwner" | "role" | "effective">;
  target: AdministrativeTargetAccountState;
  rawChanges: Record<string, unknown>;
  expectedState: unknown;
  reason?: unknown;
}): StaffAccountValidationResult {
  const { actor, target, rawChanges, expectedState } = input;

  if (!rawChanges || typeof rawChanges !== "object" || Array.isArray(rawChanges)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_payload",
      message: "حمولة تعديل الحساب غير صالحة.",
    };
  }

  // 1. Reject the ENTIRE batch if ANY disallowed or unknown field is present.
  const keys = Object.keys(rawChanges);
  const disallowedFields = keys.filter((key) => !ALLOWED_FIELD_SET.has(key));
  if (disallowedFields.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "disallowed_fields",
      message: "يحتوي الطلب على حقول غير مسموح بتعديلها من محرر الحساب؛ رُفضت الدفعة بالكامل.",
      disallowedFields,
    };
  }

  // 2. Validate expectedState (field-level CAS)
  if (!expectedState || typeof expectedState !== "object" || Array.isArray(expectedState)) {
    return {
      ok: false,
      status: 409,
      code: "missing_expected_state",
      message: "يجب إرسال الحالة الحالية للحساب للتحقق من عدم وجود تعديل متزامن.",
      current: {
        displayName: target.displayName,
        isActive: target.isActive,
        role: target.role,
        partyId: target.partyId,
      },
    };
  }

  const exp = expectedState as Record<string, unknown>;
  const currentState: StaffAccountExpectedState = {
    displayName: target.displayName,
    isActive: target.isActive,
    role: target.role,
    partyId: target.partyId,
  };
  if (
    exp.displayName !== currentState.displayName ||
    exp.isActive !== currentState.isActive ||
    exp.role !== currentState.role ||
    (exp.partyId ?? null) !== currentState.partyId
  ) {
    return {
      ok: false,
      status: 409,
      code: "account_state_conflict",
      message: "تغيّرت بيانات هذا الحساب من جلسة أخرى؛ حدّث البطاقة وراجع التغييرات قبل الحفظ.",
      current: currentState,
    };
  }

  // 3. Parse and validate each requested change
  const parsed: StaffAccountPatchChanges = {};
  const changedFields: AllowedAccountPatchField[] = [];

  if ("displayName" in rawChanges) {
    if (typeof rawChanges.displayName !== "string") {
      return { ok: false, status: 400, code: "invalid_display_name", message: "الاسم المعروض نص غير صالح." };
    }
    const cleanName = rawChanges.displayName.trim();
    if (cleanName.length < 2 || cleanName.length > 100) {
      return { ok: false, status: 400, code: "invalid_display_name", message: "الاسم المعروض يجب أن يكون بين حرفين و100 حرف." };
    }
    if (cleanName !== target.displayName) {
      parsed.displayName = cleanName;
      changedFields.push("displayName");
    }
  }

  if ("isActive" in rawChanges) {
    if (typeof rawChanges.isActive !== "boolean") {
      return { ok: false, status: 400, code: "invalid_is_active", message: "حالة التفعيل يجب أن تكون قيمة منطقية." };
    }
    if (rawChanges.isActive !== target.isActive) {
      parsed.isActive = rawChanges.isActive;
      changedFields.push("isActive");
    }
  }

  if ("role" in rawChanges) {
    if (typeof rawChanges.role !== "string" || !VALID_ROLE_SET.has(rawChanges.role)) {
      return { ok: false, status: 400, code: "invalid_role", message: "قالب الدور المختار غير صالح." };
    }
    if (rawChanges.role !== target.role) {
      parsed.role = rawChanges.role as Role;
      changedFields.push("role");
    }
  }

  if ("partyId" in rawChanges) {
    const rawParty = rawChanges.partyId;
    if (rawParty !== null && (typeof rawParty !== "number" || !Number.isInteger(rawParty) || rawParty <= 0)) {
      return { ok: false, status: 400, code: "invalid_party_id", message: "معرّف الطبيب المرتبط غير صالح." };
    }
    const nextParty = rawParty === null ? null : rawParty;
    if (nextParty !== target.partyId) {
      parsed.partyId = nextParty;
      changedFields.push("partyId");
    }
  }

  if (changedFields.length === 0) {
    return {
      ok: true,
      changes: {},
      changedFields: [],
      reason: null,
      requiresSessionRevocation: false,
    };
  }

  // 4. Protect Verified Owner
  if (target.isOwner) {
    if (parsed.isActive === false || parsed.role !== undefined || parsed.partyId !== undefined) {
      return {
        ok: false,
        status: 403,
        code: "protected_owner",
        message: "حساب المالك الموثّق محمي بالكامل — لا يمكن تعطيله أو تغيير دوره أو ربطه.",
      };
    }
    if (!actor.isOwner) {
      return {
        ok: false,
        status: 403,
        code: "protected_owner",
        message: "لا يمكن لغير المالك تعديل بيانات حساب المالك الموثّق.",
      };
    }
  }

  // 5. Block self-deactivation and self-role-change
  if (actor.userId === target.userId) {
    if (parsed.isActive === false) {
      return {
        ok: false,
        status: 403,
        code: "self_deactivation_forbidden",
        message: "لا يمكنك تعطيل حسابك بنفسك.",
      };
    }
    if (parsed.role !== undefined) {
      return {
        ok: false,
        status: 403,
        code: "self_role_change_forbidden",
        message: "لا يمكنك تغيير دور حسابك بنفسك.",
      };
    }
  }

  // 6. Owner-only fields: role and clinician link (`partyId`)
  if ((parsed.role !== undefined || parsed.partyId !== undefined) && !actor.isOwner) {
    return {
      ok: false,
      status: 403,
      code: "owner_only_field",
      message: "تغيير الدور أو ربط الطبيب محجوز للمالك الموثّق وحده.",
    };
  }

  // 7. Delegated non-owner checks
  if (!actor.isOwner) {
    if (target.role === "admin" || target.hasDelegation) {
      return {
        ok: false,
        status: 403,
        code: "delegated_peer_forbidden",
        message: "لا يمكن للمفوّض تعديل حساب مدير أو مفوّض صلاحيات آخر.",
      };
    }
    if (parsed.displayName !== undefined && !actor.effective["staff.profile.edit"]) {
      return {
        ok: false,
        status: 403,
        code: "missing_capability",
        message: "لا تملك صلاحية تعديل بيانات حسابات الطاقم.",
      };
    }
    if (parsed.isActive !== undefined && !actor.effective["staff.accounts.disable"]) {
      return {
        ok: false,
        status: 403,
        code: "missing_capability",
        message: "لا تملك صلاحية تفعيل أو تعطيل حسابات الطاقم.",
      };
    }
  }

  // 8. Written reason required for sensitive lifecycle changes
  const cleanReason =
    typeof input.reason === "string" && input.reason.trim() ? input.reason.trim().slice(0, 300) : null;
  const requiresReason =
    parsed.isActive !== undefined || parsed.role !== undefined || parsed.partyId !== undefined;
  if (requiresReason && (!cleanReason || cleanReason.length < 3)) {
    return {
      ok: false,
      status: 400,
      code: "reason_required",
      message: "اكتب سببًا واضحًا (٣ أحرف على الأقل) لتغيير حالة الحساب أو الدور أو ربط الطبيب.",
    };
  }

  const requiresSessionRevocation =
    parsed.isActive === false || parsed.role !== undefined || parsed.partyId !== undefined;

  return {
    ok: true,
    changes: parsed,
    changedFields,
    reason: cleanReason,
    requiresSessionRevocation,
  };
}

export type SaveStaffAccountResult =
  | {
      ok: true;
      account: AdministrativeTargetAccountState;
      changedFields: AllowedAccountPatchField[];
      sessionsRevoked: boolean;
      commissionHistoryPartyIds?: number[];
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409;
      code: string;
      message: string;
      disallowedFields?: string[];
      current?: StaffAccountExpectedState;
    };

export interface DoctorCommissionChangeInput {
  targetUserId: number;
  previousPartyId: number | null;
  nextPartyId: number | null;
  actorUsername: string;
  reason: string | null;
}

/**
 * Records the append-only commission history side-effect inside the SAME transaction
 * when a staff account's clinician link (`partyId`) changes (HANDOFF §5.5 Item A).
 *
 * - Never mutates or deletes past rows (`doctor_commission_history` is append-only).
 * - Locks involved doctor party rows in ascending ID order before inserting.
 * - Preserves historical commission lineage prior to NOW().
 */
export async function doctorCommissionChangeOn(
  client: Pick<DbClient, "query">,
  input: DoctorCommissionChangeInput,
): Promise<{ recordedPartyIds: number[] }> {
  if (input.previousPartyId === input.nextPartyId) {
    return { recordedPartyIds: [] };
  }

  const tableCheck = await client.query<{ tbl: string | null }>(
    `SELECT to_regclass('public.doctor_commission_history') AS tbl`,
  );
  if (!tableCheck.rows[0]?.tbl) {
    return { recordedPartyIds: [] };
  }

  const partyIds = [input.previousPartyId, input.nextPartyId]
    .filter((id): id is number => id !== null && Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b);
  const uniquePartyIds = [...new Set(partyIds)];
  if (uniquePartyIds.length === 0) {
    return { recordedPartyIds: [] };
  }

  const userRes = await client.query<{ commission_config: string | null }>(
    `SELECT commission_config FROM users WHERE id = $1 LIMIT 1`,
    [input.targetUserId],
  );
  let parsedConfig: Record<string, unknown> | null = null;
  const rawConfig = userRes.rows[0]?.commission_config;
  if (rawConfig && rawConfig.trim() && rawConfig.trim() !== "null") {
    try {
      const candidate = JSON.parse(rawConfig);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsedConfig = candidate as Record<string, unknown>;
      }
    } catch {
      parsedConfig = null;
    }
  }

  const partiesRes = await client.query<{ id: number; kind: string; commission_percent: string | number }>(
    `SELECT id, kind, commission_percent
       FROM parties
      WHERE id = ANY($1::int[])
      ORDER BY id
      FOR UPDATE`,
    [uniquePartyIds],
  );
  const partyById = new Map(partiesRes.rows.map((row) => [Number(row.id), row]));
  const recordedPartyIds: number[] = [];

  for (const partyId of uniquePartyIds) {
    const party = partyById.get(partyId);
    if (!party || party.kind !== "doctor") continue;
    const rawPercent = Number(party.commission_percent ?? 0);
    const boundedPercent = Number.isFinite(rawPercent)
      ? Math.min(100, Math.max(0, rawPercent))
      : 0;
    const isAttaching = partyId === input.nextPartyId;
    const nextConfig = isAttaching ? parsedConfig : null;
    const source: "party" | "advanced" = nextConfig ? "advanced" : "party";
    const entryReason = isAttaching
      ? `تحديث ربط حساب الطبيب (#${input.targetUserId})${input.reason ? ` — ${input.reason}` : ""}`
      : `فك ربط حساب الطبيب (#${input.targetUserId})${input.reason ? ` — ${input.reason}` : ""}`;

    await client.query(
      `INSERT INTO doctor_commission_history
         (party_id, percent, config, effective_from, source, reason, recorded_by)
       VALUES ($1, $2, $3::jsonb, NOW(), $4, $5, $6)`,
      [
        partyId,
        boundedPercent,
        nextConfig ? JSON.stringify(nextConfig) : null,
        source,
        entryReason.slice(0, 300),
        input.actorUsername,
      ],
    );
    recordedPartyIds.push(partyId);
  }

  return { recordedPartyIds };
}

/**
 * Persists a validated staff account edit inside a single locked transaction with
 * atomic audit and immediate target session revocation.
 */
export async function saveStaffAccountChange(
  pool: DbPool,
  input: {
    actorSession: SessionPayload;
    targetUserId: number;
    changes: Record<string, unknown>;
    expectedState: unknown;
    reason?: unknown;
  },
): Promise<SaveStaffAccountResult> {
  let shouldRevokeTarget = false;

  const outcome = await withGovernanceTransaction(pool, input.actorSession, async (ctx) => {
    // 1. Lock actor & target user rows FOR UPDATE in deterministic ascending ID order
    const lockIds = [...new Set([ctx.actor.userId, input.targetUserId])].sort((a, b) => a - b);
    await ctx.client.query(`SELECT id FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [lockIds]);

    // 2. Re-verify actor AFTER lock acquisition
    const freshActor = await ctx.revalidateActor();

    // 3. Load administrative target state (including inactive accounts!)
    const target = await loadAdministrativeTargetState(ctx.client, input.targetUserId);
    if (!target) {
      return {
        ok: false as const,
        status: 404 as const,
        code: "target_not_found",
        message: "حساب الموظف غير موجود.",
      };
    }

    // 4. Validate batch, CAS, and authority rules
    const validation = validateStaffAccountChange({
      actor: freshActor,
      target,
      rawChanges: input.changes,
      expectedState: input.expectedState,
      reason: input.reason,
    });
    if (!validation.ok) return validation;

    if (validation.changedFields.length === 0) {
      return {
        ok: true as const,
        account: target,
        changedFields: [],
        sessionsRevoked: false,
      };
    }

    // 5. If clinician link is changing to a non-null partyId, verify it's an active doctor party
    if (validation.changes.partyId !== undefined && validation.changes.partyId !== null) {
      const partyCheck = await ctx.client.query<{ id: number }>(
        `SELECT id FROM parties WHERE id = $1 AND kind = 'doctor' AND is_active = true LIMIT 1`,
        [validation.changes.partyId],
      );
      if (partyCheck.rows.length === 0) {
        return {
          ok: false as const,
          status: 400 as const,
          code: "invalid_doctor_party",
          message: "جهة الطبيب المختارة غير موجودة أو غير نشطة.",
        };
      }
    }

    // 6. Apply UPDATE using parameterized fields only
    const nextDisplayName = validation.changes.displayName ?? target.displayName;
    const nextIsActive = validation.changes.isActive ?? target.isActive;
    const nextRole = validation.changes.role ?? target.role;
    const nextPartyId =
      validation.changes.partyId !== undefined ? validation.changes.partyId : target.partyId;

    await ctx.client.query(
      `UPDATE users
          SET display_name = $2,
              is_active = $3,
              role = $4,
              party_id = $5
        WHERE id = $1`,
      [target.userId, nextDisplayName, nextIsActive, nextRole, nextPartyId],
    );

    // 6b. Record clinician commission-lineage side-effect inside the SAME transaction (Item A)
    let commissionHistoryPartyIds: number[] = [];
    if (validation.changedFields.includes("partyId")) {
      const commSideEffect = await doctorCommissionChangeOn(ctx.client, {
        targetUserId: target.userId,
        previousPartyId: target.partyId,
        nextPartyId,
        actorUsername: freshActor.username,
        reason: validation.reason,
      });
      commissionHistoryPartyIds = commSideEffect.recordedPartyIds;
    }

    // 7. Atomic audit inside the SAME transaction (no secrets, no password hashes)
    const beforeSummary: Record<string, unknown> = {};
    const afterSummary: Record<string, unknown> = {};
    for (const field of validation.changedFields) {
      beforeSummary[field] = target[field];
      afterSummary[field] = validation.changes[field];
    }

    await insertAuditRowOn(ctx.client, {
      action: "staff.account.update",
      entity: "user",
      entityId: target.userId,
      entityLabel: target.username,
      details: {
        الموظف: nextDisplayName,
        الحقول_المعدلة: validation.changedFields,
        قبل: beforeSummary,
        بعد: afterSummary,
        إبطال_جلسات_الهدف: validation.requiresSessionRevocation,
        ...(commissionHistoryPartyIds.length > 0
          ? { سجل_العمولات_المحدث: commissionHistoryPartyIds }
          : {}),
        ...(validation.reason ? { السبب: validation.reason } : {}),
      },
      actor: freshActor.username,
      actorRole: freshActor.role,
    });

    const refreshed = await loadAdministrativeTargetState(ctx.client, target.userId);
    shouldRevokeTarget = validation.requiresSessionRevocation;

    return {
      ok: true as const,
      account: refreshed ?? {
        ...target,
        displayName: nextDisplayName,
        isActive: nextIsActive,
        role: nextRole,
        partyId: nextPartyId,
      },
      changedFields: validation.changedFields,
      sessionsRevoked: validation.requiresSessionRevocation,
      ...(commissionHistoryPartyIds.length > 0 ? { commissionHistoryPartyIds } : {}),
    };
  });

  // 8. Immediately revoke target's active sessions upon COMMIT
  if (outcome.ok && shouldRevokeTarget) {
    revokeAllUserSessions(input.targetUserId);
  }

  return outcome;
}
