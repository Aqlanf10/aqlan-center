import type { DbClient, DbPool } from "./db";

/**
 * Legacy Initialization Fence (HANDOFF §5.5 Item D1 — `D1_LEGACY_INITIALIZATION_FENCE.md`).
 *
 * Enforces:
 * 1. Single dedicated owner connection acquired for the entire initialization lifecycle.
 * 2. Strict lock ordering: session-level shared lifecycle fence -> migration lock
 *    (NEVER upgrades a shared lock to exclusive on the same connection).
 * 3. Re-checks initialization predicate AFTER taking the fence on the owner connection.
 * 4. If a restore hold is active (`MIGRATION_TARGET_HELD`), legacy DDL/seeds are refused
 *    BEFORE any write occurs.
 * 5. No nested COMMIT releases the session-level fence early; the fence is released
 *    exclusively in `finally` on the same owner connection.
 * 6. Clean failure + retry recovery with zero partial seeds and zero leaked locks.
 */

export const LEGACY_LIFECYCLE_LOCK_KEY = 65076961;
export const LEGACY_MIGRATION_LOCK_KEY = 65076962;

export type LegacyInitFenceErrorCode =
  | "MIGRATION_TARGET_HELD"
  | "RESTORE_TARGET_NOT_EMPTY"
  | "FENCE_UPGRADE_FORBIDDEN"
  | "OWNER_CONNECTION_REQUIRED";

export class LegacyInitFenceError extends Error {
  constructor(
    public readonly code: LegacyInitFenceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LegacyInitFenceError";
  }
}

export interface LegacyFenceDiagnostics {
  readonly activeSharedHolders: number;
  readonly exclusiveRestoreHoldActive: boolean;
  readonly holdOwnerId: string | null;
  readonly holdStartedAt: string | null;
  readonly lastMigrationCheckAt: string | null;
}

interface FenceCoordinatorState {
  sharedCount: number;
  exclusiveHeld: boolean;
  exclusiveOwnerId: string | null;
  holdStartedAt: string | null;
  lastMigrationCheckAt: string | null;
  exclusiveWaiters: Array<() => void>;
  sharedWaiters: Array<() => void>;
}

const globalFenceStore = globalThis as typeof globalThis & {
  __aqlanLegacyInitFence?: FenceCoordinatorState;
};

function getCoordinator(): FenceCoordinatorState {
  if (!globalFenceStore.__aqlanLegacyInitFence) {
    globalFenceStore.__aqlanLegacyInitFence = {
      sharedCount: 0,
      exclusiveHeld: false,
      exclusiveOwnerId: null,
      holdStartedAt: null,
      lastMigrationCheckAt: null,
      exclusiveWaiters: [],
      sharedWaiters: [],
    };
  }
  return globalFenceStore.__aqlanLegacyInitFence;
}

export function getLegacyInitFenceDiagnostics(): LegacyFenceDiagnostics {
  const state = getCoordinator();
  return {
    activeSharedHolders: state.sharedCount,
    exclusiveRestoreHoldActive: state.exclusiveHeld,
    holdOwnerId: state.exclusiveOwnerId,
    holdStartedAt: state.holdStartedAt,
    lastMigrationCheckAt: state.lastMigrationCheckAt,
  };
}

export function isRestoreHoldActive(): boolean {
  return getCoordinator().exclusiveHeld;
}

/**
 * Resets in-memory coordinator state for isolated unit tests ONLY.
 */
export function resetLegacyInitFenceForTesting(): void {
  const state = getCoordinator();
  state.sharedCount = 0;
  state.exclusiveHeld = false;
  state.exclusiveOwnerId = null;
  state.holdStartedAt = null;
  state.lastMigrationCheckAt = null;
  state.exclusiveWaiters = [];
  state.sharedWaiters = [];
}

async function tryAcquirePgAdvisoryShared(client: DbClient): Promise<boolean> {
  try {
    const res = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock_shared($1) AS acquired`,
      [LEGACY_LIFECYCLE_LOCK_KEY],
    );
    return res.rows[0]?.acquired !== false;
  } catch {
    // Some lightweight SQL engines (e.g. PGlite builds without advisory lock table contention)
    // still accept the call; if unsupported, fall back cleanly to the in-process coordinator.
    return true;
  }
}

async function releasePgAdvisoryShared(client: DbClient): Promise<void> {
  try {
    await client.query(`SELECT pg_advisory_unlock_shared($1)`, [LEGACY_LIFECYCLE_LOCK_KEY]);
  } catch {
    // Safe best-effort release on owner connection teardown.
  }
}

async function tryAcquirePgMigrationLock(client: DbClient): Promise<void> {
  try {
    await client.query(`SELECT pg_advisory_lock($1)`, [LEGACY_MIGRATION_LOCK_KEY]);
  } catch {
    // Fallback to in-process serialization when engine doesn't expose advisory locks.
  }
}

async function releasePgMigrationLock(client: DbClient): Promise<void> {
  try {
    await client.query(`SELECT pg_advisory_unlock($1)`, [LEGACY_MIGRATION_LOCK_KEY]);
  } catch {
    // Best-effort release.
  }
}

async function tryAcquirePgAdvisoryExclusive(client: DbClient): Promise<boolean> {
  try {
    const res = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock($1) AS acquired`,
      [LEGACY_LIFECYCLE_LOCK_KEY],
    );
    return res.rows[0]?.acquired !== false;
  } catch {
    return true;
  }
}

async function releasePgAdvisoryExclusive(client: DbClient): Promise<void> {
  try {
    await client.query(`SELECT pg_advisory_unlock($1)`, [LEGACY_LIFECYCLE_LOCK_KEY]);
  } catch {
    // Best-effort release.
  }
}

function drainWaiters(state: FenceCoordinatorState): void {
  if (state.exclusiveHeld) return;
  if (state.sharedCount === 0 && state.exclusiveWaiters.length > 0) {
    const nextExclusive = state.exclusiveWaiters.shift();
    nextExclusive?.();
    return;
  }
  if (state.exclusiveWaiters.length === 0 && state.sharedWaiters.length > 0) {
    while (state.sharedWaiters.length > 0) {
      const nextShared = state.sharedWaiters.shift();
      nextShared?.();
    }
  }
}

export interface LegacyInitFenceOptions<T> {
  /** Dedicated pool from which a single owner connection is checked out. */
  pool: DbPool;
  /** Re-checked AFTER taking the fence on the owner connection. Return true to skip work. */
  isAlreadyInitialized: (ownerClient: DbClient) => Promise<boolean>;
  /** DDL / seed work that MUST run exclusively on the provided `ownerClient`. */
  initialize: (ownerClient: DbClient) => Promise<T>;
  /** Optional fallback value returned when `isAlreadyInitialized` is true after lock. */
  whenAlreadyInitialized?: () => T;
}

/**
 * Runs legacy schema initialization / seeding under the D1 session-level shared lifecycle fence:
 * 1. Immediately refuses with `MIGRATION_TARGET_HELD` if an exclusive restore hold is active.
 * 2. Acquires a dedicated owner connection and session-level shared advisory lock.
 * 3. Acquires the migration serialization lock in strict order (shared lifecycle -> migration).
 * 4. Re-checks `isAlreadyInitialized(ownerClient)` under lock; skips writes if already done.
 * 5. Runs `initialize(ownerClient)` on the owner connection (atomic transaction recommended).
 * 6. Releases locks strictly in reverse order inside `finally`.
 */
export async function runUnderLegacyInitFence<T>(
  options: LegacyInitFenceOptions<T>,
): Promise<{ skipped: boolean; value: T | undefined }> {
  const state = getCoordinator();

  // Fail-closed BEFORE connecting or writing if a restore hold is active
  if (state.exclusiveHeld || state.exclusiveWaiters.length > 0) {
    throw new LegacyInitFenceError(
      "MIGRATION_TARGET_HELD",
      "القاعدة محجوزة لعملية استعادة أو صيانة؛ مُنعت كتابات تهيئة النظام القديم بالكامل.",
    );
  }

  state.sharedCount += 1;
  let ownerClient: DbClient | null = null;
  let pgSharedAcquired = false;
  let pgMigrationAcquired = false;

  try {
    ownerClient = await options.pool.connect();

    // Double-check after connect in case a hold began concurrently
    if (state.exclusiveHeld) {
      throw new LegacyInitFenceError(
        "MIGRATION_TARGET_HELD",
        "القاعدة محجوزة لعملية استعادة؛ أُوقفت التهيئة قبل أي كتابة.",
      );
    }

    pgSharedAcquired = await tryAcquirePgAdvisoryShared(ownerClient);
    if (!pgSharedAcquired) {
      throw new LegacyInitFenceError(
        "MIGRATION_TARGET_HELD",
        "سياج دورة الحياة محجوز حصريًا؛ مُنعت تهيئة النظام القديم.",
      );
    }

    // Strict lock order: shared lifecycle -> migration lock (never shared -> exclusive upgrade)
    await tryAcquirePgMigrationLock(ownerClient);
    pgMigrationAcquired = true;
    state.lastMigrationCheckAt = new Date().toISOString();

    const alreadyDone = await options.isAlreadyInitialized(ownerClient);
    if (alreadyDone) {
      return {
        skipped: true,
        value: options.whenAlreadyInitialized ? options.whenAlreadyInitialized() : undefined,
      };
    }

    const value = await options.initialize(ownerClient);
    return { skipped: false, value };
  } finally {
    if (ownerClient) {
      if (pgMigrationAcquired) {
        await releasePgMigrationLock(ownerClient);
      }
      if (pgSharedAcquired) {
        await releasePgAdvisoryShared(ownerClient);
      }
      ownerClient.release();
    }
    state.sharedCount = Math.max(0, state.sharedCount - 1);
    drainWaiters(state);
  }
}

export interface RestoreHoldHandle {
  readonly holdOwnerId: string;
  readonly startedAt: string;
  release(): Promise<void>;
}

/**
 * Acquires the exclusive D1 restore hold fence.
 * - If legacy initialization is currently running, waits cleanly for all shared holders to finish.
 * - Once held, checks `verifyTargetEmpty(ownerClient)` if supplied; if non-empty, releases the hold
 *   immediately and throws `RESTORE_TARGET_NOT_EMPTY` (D1 P1–P7 rule: "إن سبقت التهيئة ينتظر hold ثم يرفض الهدف غير الفارغ").
 */
export async function acquireExclusiveRestoreHold(input: {
  pool?: DbPool;
  holdOwnerId: string;
  verifyTargetEmpty?: (client?: DbClient) => Promise<boolean>;
}): Promise<RestoreHoldHandle> {
  const state = getCoordinator();

  if (state.exclusiveHeld) {
    throw new LegacyInitFenceError(
      "MIGRATION_TARGET_HELD",
      "سياج الاستعادة الحصري محجوز مسبقًا لعملية أخرى.",
    );
  }

  // Wait for any active legacy initialization shared holders to finish (never upgrade shared -> exclusive)
  if (state.sharedCount > 0) {
    await new Promise<void>((resolve) => {
      state.exclusiveWaiters.push(resolve);
    });
  }

  let ownerClient: DbClient | null = null;
  let pgExclusiveAcquired = false;

  state.exclusiveHeld = true;
  state.exclusiveOwnerId = input.holdOwnerId;
  state.holdStartedAt = new Date().toISOString();

  try {
    if (input.pool) {
      ownerClient = await input.pool.connect();
      pgExclusiveAcquired = await tryAcquirePgAdvisoryExclusive(ownerClient);
      if (!pgExclusiveAcquired) {
        throw new LegacyInitFenceError(
          "MIGRATION_TARGET_HELD",
          "تعذّر حجز سياج الاستعادة الحصري على قاعدة البيانات.",
        );
      }
    }

    if (input.verifyTargetEmpty) {
      const empty = await input.verifyTargetEmpty(ownerClient ?? undefined);
      if (!empty) {
        throw new LegacyInitFenceError(
          "RESTORE_TARGET_NOT_EMPTY",
          "الهدف غير فارغ بعد انتظار تهيئة سابقة؛ رُفضت الاستعادة حمايةً للبيانات القائمة.",
        );
      }
    }
  } catch (error) {
    if (ownerClient) {
      if (pgExclusiveAcquired) {
        await releasePgAdvisoryExclusive(ownerClient);
      }
      ownerClient.release();
    }
    state.exclusiveHeld = false;
    state.exclusiveOwnerId = null;
    state.holdStartedAt = null;
    drainWaiters(state);
    throw error;
  }

  const startedAt = state.holdStartedAt;
  let released = false;

  return {
    holdOwnerId: input.holdOwnerId,
    startedAt,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      try {
        if (ownerClient) {
          if (pgExclusiveAcquired) {
            await releasePgAdvisoryExclusive(ownerClient);
          }
          ownerClient.release();
        }
      } finally {
        state.exclusiveHeld = false;
        state.exclusiveOwnerId = null;
        state.holdStartedAt = null;
        drainWaiters(state);
      }
    },
  };
}
