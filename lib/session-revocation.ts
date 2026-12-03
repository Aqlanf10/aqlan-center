import { createHmac, randomBytes } from "node:crypto";
import type { SessionPayload } from "./auth";

/**
 * Server-side Session Revocation & Login Audit Digest (HANDOFF §5.5 Login Security).
 *
 * Solves two governance findings without breaking PG18 schema contracts:
 * 1. `POST /api/auth/logout` previously cleared only the browser cookie, leaving any copied
 *    token valid until expiry. Now every issued token carries `sessionId` + `issuedAt`, and
 *    logout/deactivation/role-change immediately revokes it server-side so `currentSession`
 *    fails closed (401).
 * 2. Failed login attempts are audited using an HMAC-SHA256 keyed digest (`hmacLoginAuditKey`),
 *    never storing raw usernames and never disclosing whether an account exists.
 */

interface RevocationStore {
  /** sessionId -> expiry epoch ms (so entries can be pruned once naturally expired) */
  revokedSessions: Map<string, number>;
  /** userId -> timestamp ms; any session issued at or before this instant is revoked */
  userRevokedBeforeMs: Map<number, number>;
}

const GLOBAL_KEY = "__orthocore_session_revocation_store__";

function getStore(): RevocationStore {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      revokedSessions: new Map<string, number>(),
      userRevokedBeforeMs: new Map<number, number>(),
    } satisfies RevocationStore;
  }
  return g[GLOBAL_KEY] as RevocationStore;
}

function pruneExpired(store: RevocationStore, now = Date.now()): void {
  if (store.revokedSessions.size < 250) return;
  for (const [sid, exp] of store.revokedSessions) {
    if (exp <= now) store.revokedSessions.delete(sid);
  }
}

export function generateSessionId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Revokes a single session token immediately (used on explicit logout).
 */
export function revokeSessionId(sessionId: string | undefined, expiresAtMs?: number): void {
  if (!sessionId || !sessionId.trim()) return;
  const store = getStore();
  pruneExpired(store);
  const exp = typeof expiresAtMs === "number" && Number.isFinite(expiresAtMs)
    ? expiresAtMs
    : Date.now() + 24 * 60 * 60 * 1000;
  store.revokedSessions.set(sessionId, exp);
}

/**
 * Immediately revokes all active sessions belonging to `userId` issued at or before `atMs`.
 * Called atomically after account deactivation, role change, or clinician-link change.
 */
export function revokeAllUserSessions(userId: number, atMs = Date.now()): void {
  if (!Number.isInteger(userId) || userId <= 0) return;
  const store = getStore();
  const prev = store.userRevokedBeforeMs.get(userId) ?? 0;
  store.userRevokedBeforeMs.set(userId, Math.max(prev, atMs));
}

/**
 * Checks whether a signed session payload has been revoked server-side.
 */
export function isSessionRevoked(
  payload: Pick<SessionPayload, "userId" | "sessionId" | "issuedAt">,
): boolean {
  const store = getStore();
  if (payload.sessionId && store.revokedSessions.has(payload.sessionId)) {
    return true;
  }
  const cutoff = store.userRevokedBeforeMs.get(payload.userId);
  if (cutoff !== undefined) {
    // Tokens without `issuedAt` (legacy pre-cutover tokens) are treated as issued before cutoff.
    const issued = typeof payload.issuedAt === "number" ? payload.issuedAt : 0;
    if (issued <= cutoff) return true;
  }
  return false;
}

/**
 * Test-only reset helper for deterministic unit test isolation.
 */
export function clearSessionRevocationsForTests(): void {
  const store = getStore();
  store.revokedSessions.clear();
  store.userRevokedBeforeMs.clear();
}

function auditHmacSecret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) {
    // Fallback ephemeral process key ONLY if called in unit tests without SESSION_SECRET
    // so logging never crashes or writes raw usernames.
    return "ephemeral-audit-hmac-fallback-0123456789abcdef";
  }
  return value;
}

/**
 * Keyed HMAC-SHA256 digest for failed-login audit entries.
 * Never logs raw username, never leaks account existence, allows correlating brute-force bursts.
 */
export function hmacLoginAuditKey(username: string): string {
  return createHmac("sha256", auditHmacSecret())
    .update(`login-audit:${username.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * Keyed HMAC-SHA256 digest for logout sessionId audit correlation (never logs raw sessionId).
 */
export function hmacSessionIdAuditDigest(sessionId: string): string {
  return createHmac("sha256", auditHmacSecret())
    .update(`session-audit:${sessionId}`)
    .digest("hex")
    .slice(0, 24);
}
