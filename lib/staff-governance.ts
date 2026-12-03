import { NextResponse } from "next/server";
import { sessionCredentialVersion, type SessionPayload } from "./auth";
import { describeAudit, sanitizeDetails, type AuditAction } from "./audit";
import type { DbClient, DbPool } from "./db";
import { requireSession, revalidateSessionInTransaction } from "./session";
import { isSessionRevoked } from "./session-revocation";
import { resolveLiveStaffAccess, type LiveStaffAccessSnapshot } from "./staff-access-server";
import type { Role } from "./roles";
import type { StaffModuleCapability } from "./staff-modules";

/**
 * Governance Runtime Helpers (M0–M5 Unified Identity & Transaction Rules).
 *
 * Enforces:
 * 1. Atomic transactional audit (`insertAuditRowOn`) — any audit insert failure rolls back the business write.
 * 2. Single-snapshot `REPEATABLE READ READ ONLY` reads (`runGovernanceReadSnapshot`).
 * 3. Re-verification of session + live capabilities AFTER row locks (`withGovernanceTransaction`).
 * 4. Uniform `404` out-of-scope response indistinguishable from missing records.
 * 5. Strict allowlist financial field stripping (deleted keys, NEVER zeroed).
 */

export const NO_STORE_HEADERS = Object.freeze({
  "Cache-Control": "private, no-store",
});

export interface TransactionalAuditInput {
  action: AuditAction;
  entity?: string | null;
  entityId?: string | number | null;
  entityLabel?: string | null;
  details?: Record<string, unknown> | null;
  actor: string;
  actorRole?: string | null;
  sourceIp?: string | null;
  userAgent?: string | null;
}

/**
 * Inserts a row into `audit_log` on the caller's active DB transaction.
 * Throws on any failure so the surrounding transaction rolls back atomically.
 * Note: `audit_log` intentionally has NO `entity_label` column; `describeAudit`
 * encodes the label into `summary`.
 */
export async function insertAuditRowOn(
  client: Pick<DbClient, "query">,
  input: TransactionalAuditInput,
): Promise<void> {
  const summary = describeAudit(input.action, input.entityLabel ?? null);
  const details = sanitizeDetails(input.details ?? null);
  await client.query(
    `INSERT INTO audit_log (action, entity, entity_id, summary, details, actor, actor_role, source_ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.action,
      input.entity ?? null,
      input.entityId != null ? String(input.entityId) : null,
      summary,
      details ? JSON.stringify(details) : null,
      input.actor,
      input.actorRole ?? null,
      input.sourceIp ?? null,
      input.userAgent ?? null,
    ],
  );
}

export class GovernanceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GovernanceError";
  }
}

export function governanceErrorResponse(error: GovernanceError): NextResponse {
  return NextResponse.json(
    {
      code: error.code,
      message: error.message,
      ...(error.extra ?? {}),
    },
    { status: error.status, headers: NO_STORE_HEADERS },
  );
}

/**
 * Uniform 404 for out-of-scope records — identical status, code, and Arabic message
 * to a missing record so callers cannot enumerate out-of-scope patient IDs.
 */
export function outOfScopeNotFound(message: string): GovernanceError {
  return new GovernanceError(404, "not_found", message);
}

export interface GovernanceTxContext {
  client: DbClient;
  session: SessionPayload;
  actor: LiveStaffAccessSnapshot;
  revalidateActor: () => Promise<LiveStaffAccessSnapshot>;
  insertAudit: (input: Omit<TransactionalAuditInput, "actor" | "actorRole">) => Promise<void>;
}

/**
 * Executes a write operation inside a single READ COMMITTED transaction with:
 * - Immediate session + live authority validation
 * - `revalidateActor()` helper for post-lock re-verification
 * - `insertAudit()` helper bound to the same transaction client
 * - Automatic rollback on any error (including audit insert failure)
 */
export async function withGovernanceTransaction<T>(
  pool: DbPool,
  session: SessionPayload,
  work: (ctx: GovernanceTxContext) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const revalidateActor = async (): Promise<LiveStaffAccessSnapshot> => {
      const freshSession = await revalidateSessionInTransaction(session, client);
      if (!freshSession) {
        throw new GovernanceError(401, "session_revoked", "انتهت الجلسة أو أُبطلت. سجّل الدخول من جديد.");
      }
      const freshActor = await resolveLiveStaffAccess(freshSession, client);
      if (!freshActor || !freshActor.isActive) {
        throw new GovernanceError(401, "session_revoked", "الحساب غير نشط أو انتهت صلاحيته.");
      }
      return freshActor;
    };

    const initialActor = await revalidateActor();
    const insertAudit: GovernanceTxContext["insertAudit"] = (input) =>
      insertAuditRowOn(client, {
        ...input,
        actor: initialActor.username,
        actorRole: initialActor.role,
      });

    const result = await work({
      client,
      session,
      actor: initialActor,
      revalidateActor,
      insertAudit,
    });

    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export interface GovernanceReadContext {
  client: DbClient;
  session: SessionPayload;
  actor: LiveStaffAccessSnapshot;
}

/**
 * Executes a consistent single-snapshot read inside `REPEATABLE READ READ ONLY`.
 * Authority, patient scope, and business rows are all read from the exact same DB snapshot.
 * Uses a lock-free SELECT for credential re-verification because PostgreSQL strictly
 * forbids `FOR SHARE` inside a `READ ONLY` transaction.
 */
export async function runGovernanceReadSnapshot<T>(
  pool: DbPool,
  session: SessionPayload,
  work: (ctx: GovernanceReadContext) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (
      !session.credentialVersion ||
      isSessionRevoked(session) ||
      session.expiresAt < Date.now()
    ) {
      throw new GovernanceError(401, "session_revoked", "انتهت الجلسة. سجّل الدخول من جديد.");
    }
    const userRes = await client.query<{
      id: number;
      username: string;
      role: string;
      is_active: boolean;
      password_hash: string;
      party_id: number | null;
    }>(
      `SELECT id, username, role, is_active, password_hash, party_id
         FROM users
        WHERE id = $1
        LIMIT 1`,
      [session.userId],
    );
    const userRow = userRes.rows[0];
    if (
      !userRow ||
      !userRow.is_active ||
      userRow.role !== session.role ||
      sessionCredentialVersion(userRow.password_hash) !== session.credentialVersion
    ) {
      throw new GovernanceError(401, "session_revoked", "انتهت الجلسة. سجّل الدخول من جديد.");
    }
    const freshSession: SessionPayload = {
      ...session,
      partyId: userRow.party_id != null ? Number(userRow.party_id) : null,
    };
    const actor = await resolveLiveStaffAccess(freshSession, client);
    if (!actor || !actor.isActive) {
      throw new GovernanceError(401, "session_revoked", "الحساب غير نشط. سجّل الدخول من جديد.");
    }
    const result = await work({ client, session: freshSession, actor });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Deletes sensitive/hidden keys from an object rather than setting them to 0 or null.
 * Satisfies Owner Decision 6615124926: hidden financial fields must be absent, not zeroed.
 */
export function omitKeys<T extends object, K extends keyof T>(
  record: T,
  keys: readonly K[],
): Omit<T, K> {
  const copy = { ...record };
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

const LAB_EVENT_FINANCIAL_KEYS = [
  "costMinor",
  "cost_minor",
  "costCurrency",
  "cost_currency",
  "exchangeRate",
  "exchange_rate",
  "costBaseMinor",
  "cost_base_minor",
  "payableId",
  "payable_id",
  "amountMinor",
  "amount_minor",
  "amount",
  "التكلفة",
  "العملة",
  "سعر_الصرف",
] as const;

const MONEY_NOTE_PATTERN = /(?:تكلفة|سعر|مبلغ|التزام|YER|SAR|USD|\d+\s*(?:ريال|دولار))/i;

/**
 * Strips monetary fields from lab order events when the caller lacks `lab.pricing.view`.
 * Addresses Security Review #527 (hiding money in lab order events).
 */
export function stripLabEventFinancials<T extends Record<string, unknown>>(events: readonly T[]): T[] {
  return events.map((event) => {
    const cleaned: Record<string, unknown> = omitKeys(event, LAB_EVENT_FINANCIAL_KEYS as unknown as (keyof T)[]);
    if (cleaned.details && typeof cleaned.details === "object" && !Array.isArray(cleaned.details)) {
      cleaned.details = omitKeys(
        cleaned.details as Record<string, unknown>,
        LAB_EVENT_FINANCIAL_KEYS as unknown as string[],
      );
    }
    if (typeof cleaned.notes === "string" && MONEY_NOTE_PATTERN.test(cleaned.notes)) {
      delete cleaned.notes;
    }
    if (typeof cleaned.note === "string" && MONEY_NOTE_PATTERN.test(cleaned.note)) {
      delete cleaned.note;
    }
    return cleaned as T;
  });
}

export interface ShiftVisibilityInput {
  isOwner: boolean;
  canViewPayments: boolean;
  canViewExpenses: boolean;
  patientScope: "none" | "own" | "all";
}

/**
 * Applies Owner Decision 2026-10-30 (Slice 26) to shift response projection:
 * - Totals are visible to shift viewers (`finance.shifts.operate` / `finance.clinic_totals.view`)
 * - Payment details require `finance.payments.view` (or `finance.invoices.view` / `finance.patient_balance.view`)
 * - Expense details require `finance.expenses.view`
 * - Unattributed shift notes & variance reason are hidden unless caller holds BOTH payment & expense view AND `patientScope === "all"` (or is Owner).
 */

export interface LiveGovernanceGuardOptions {
  /** At least one of these live capabilities must be granted (unless Verified Owner). */
  readonly anyOf?: readonly StaffModuleCapability[];
  /** Every listed live capability must be granted (unless Verified Owner). */
  readonly allOf?: readonly StaffModuleCapability[];
  /** Preserve a deployed role boundary for queues that do not filter per record. */
  readonly legacyRoleBoundary?: readonly Role[];
  /** Restricts the operation exclusively to the Verified Owner. */
  readonly ownerOnly?: boolean;
  /** Optional custom Arabic 403 message. */
  readonly forbiddenMessage?: string;
}

export type LiveGovernanceGuardResult =
  | {
      readonly ok: true;
      readonly session: SessionPayload;
      readonly actor: LiveStaffAccessSnapshot;
    }
  | {
      readonly ok: false;
      readonly response: NextResponse;
    };

export function hasAnyLiveCap(
  actor: LiveStaffAccessSnapshot,
  caps: readonly StaffModuleCapability[],
): boolean {
  if (!actor.isActive) return false;
  if (actor.isOwner) return true;
  return caps.some((cap) => actor.effective[cap] === true);
}

export function hasAllLiveCaps(
  actor: LiveStaffAccessSnapshot,
  caps: readonly StaffModuleCapability[],
): boolean {
  if (!actor.isActive) return false;
  if (actor.isOwner) return true;
  return caps.every((cap) => actor.effective[cap] === true);
}

/**
 * Unified server-side M2 route guard:
 * - Authenticates via `requireSession()` (401 + `private, no-store` when missing).
 * - Resolves live effective grants & scopes from `resolveLiveStaffAccess(session)`.
 * - Refuses inactive accounts (401/403) and revoked capabilities immediately.
 * - Never relies on raw `session.role` alone.
 */
export async function requireLiveGovernanceAccess(
  options: LiveGovernanceGuardOptions = {},
): Promise<LiveGovernanceGuardResult> {
  const session = await requireSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { code: "unauthenticated", message: "انتهت الجلسة. سجّل الدخول من جديد." },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  const actor = await resolveLiveStaffAccess(session);
  if (!actor || !actor.isActive) {
    return {
      ok: false,
      response: NextResponse.json(
        { code: "session_revoked", message: "انتهت الجلسة أو تم إيقاف الحساب." },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (options.legacyRoleBoundary && !options.legacyRoleBoundary.includes(actor.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { code: "forbidden", message: options.forbiddenMessage ?? "ليست لديك الصلاحية اللازمة." },
        { status: 403, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (options.ownerOnly && !actor.isOwner) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          code: "owner_only",
          message: options.forbiddenMessage ?? "هذا الإجراء محصور بالمالك الموثّق وحده.",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (options.allOf && options.allOf.length > 0 && !hasAllLiveCaps(actor, options.allOf)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          code: "forbidden",
          message: options.forbiddenMessage ?? "ليست لديك الصلاحية اللازمة لتنفيذ هذا الإجراء.",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (options.anyOf && options.anyOf.length > 0 && !hasAnyLiveCap(actor, options.anyOf)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          code: "forbidden",
          message: options.forbiddenMessage ?? "ليست لديك الصلاحية اللازمة للوصول إلى هذه البيانات.",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      ),
    };
  }

  return { ok: true, session, actor };
}

export function redactShiftNotesAndVariance<T extends Record<string, unknown> | null>(
  shift: T,
  visibility: ShiftVisibilityInput,
): T {
  if (!shift) return shift;
  const canSeeShiftNotes =
    visibility.isOwner ||
    (visibility.canViewPayments && visibility.canViewExpenses && visibility.patientScope === "all");
  if (canSeeShiftNotes) return shift;
  return omitKeys(shift, ["note", "differenceReason"] as (keyof NonNullable<T>)[]) as unknown as T;
}
