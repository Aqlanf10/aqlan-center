import { test } from "vitest";
import assert from "node:assert/strict";
import type { DbClient, DbPool, QueryResult } from "./db";
import {
  acquireExclusiveRestoreHold,
  getLegacyInitFenceDiagnostics,
  LegacyInitFenceError,
  resetLegacyInitFenceForTesting,
  runUnderLegacyInitFence,
} from "./legacy-init-fence";
import {
  assertTargetAcceptsRestore,
  checkLoginDuringRestore,
  checkSessionDuringRestore,
  isRecoveryRegisteredInLiveCatalog,
  refuseR5RecoveryAttempt,
  resetRestoreTargetStateForTesting,
  setRestoreTargetStateForDrill,
} from "./restore-protocol";
import { doctorCommissionChangeOn } from "./staff-account-editor";
import { buildStaffCutoverReadinessReport } from "./staff-cutover-readiness";
import { hasAllLiveCaps, hasAnyLiveCap, omitKeys } from "./staff-governance";
import type { LiveStaffAccessSnapshot } from "./staff-access-server";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

function createFakePool(log: string[] = []): DbPool {
  const client: DbClient = {
    async query<T = unknown>(sql: string): Promise<QueryResult<T>> {
      log.push(sql.trim().slice(0, 60));
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ acquired: true } as T], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      log.push("release");
    },
  };
  return {
    async query<T = unknown>(sql: string): Promise<QueryResult<T>> {
      return client.query<T>(sql);
    },
    async connect(): Promise<DbClient> {
      log.push("connect");
      return client;
    },
  };
}

test("D1 P1: active restore hold refuses legacy initialization with MIGRATION_TARGET_HELD and zero writes", async () => {
  resetLegacyInitFenceForTesting();
  const log: string[] = [];
  const pool = createFakePool(log);
  const hold = await acquireExclusiveRestoreHold({
    pool,
    holdOwnerId: "drill-p1",
    verifyTargetEmpty: async () => true,
  });

  let initCalled = false;
  await assert.rejects(
    async () => {
      await runUnderLegacyInitFence({
        pool,
        isAlreadyInitialized: async () => false,
        initialize: async () => {
          initCalled = true;
        },
      });
    },
    (err: unknown) => err instanceof LegacyInitFenceError && err.code === "MIGRATION_TARGET_HELD",
  );
  assert.equal(initCalled, false);
  await hold.release();
  assert.equal(getLegacyInitFenceDiagnostics().exclusiveRestoreHoldActive, false);
});

test("D1 P2: restore hold waits for running legacy init, then rejects non-empty target cleanly", async () => {
  resetLegacyInitFenceForTesting();
  const pool = createFakePool();
  const events: string[] = [];
  let releaseInit!: () => void;
  const initGate = new Promise<void>((resolve) => {
    releaseInit = resolve;
  });

  const initPromise = runUnderLegacyInitFence({
    pool,
    isAlreadyInitialized: async () => false,
    initialize: async () => {
      events.push("init-start");
      await initGate;
      events.push("init-done");
    },
  });

  // Let init enter the shared fence
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(getLegacyInitFenceDiagnostics().activeSharedHolders, 1);

  const holdPromise = acquireExclusiveRestoreHold({
    pool,
    holdOwnerId: "drill-p2",
    verifyTargetEmpty: async () => {
      events.push("verify-empty");
      return false; // Target already populated by init
    },
  });

  releaseInit();
  await initPromise;

  await assert.rejects(
    async () => holdPromise,
    (err: unknown) => err instanceof LegacyInitFenceError && err.code === "RESTORE_TARGET_NOT_EMPTY",
  );

  assert.deepEqual(events, ["init-start", "init-done", "verify-empty"]);
  const diag = getLegacyInitFenceDiagnostics();
  assert.equal(diag.activeSharedHolders, 0);
  assert.equal(diag.exclusiveRestoreHoldActive, false);
});

test("D1 P3 & P4: failure releases fence cleanly so retry succeeds and re-check skips duplicate work", async () => {
  resetLegacyInitFenceForTesting();
  const pool = createFakePool();
  let initialized = false;

  await assert.rejects(
    async () => {
      await runUnderLegacyInitFence({
        pool,
        isAlreadyInitialized: async () => initialized,
        initialize: async () => {
          throw new Error("transient_seed_failure");
        },
      });
    },
    /transient_seed_failure/,
  );
  assert.equal(getLegacyInitFenceDiagnostics().activeSharedHolders, 0);

  const firstOk = await runUnderLegacyInitFence({
    pool,
    isAlreadyInitialized: async () => initialized,
    initialize: async () => {
      initialized = true;
      return "seeded";
    },
  });
  assert.equal(firstOk.skipped, false);
  assert.equal(firstOk.value, "seeded");

  const secondSkip = await runUnderLegacyInitFence({
    pool,
    isAlreadyInitialized: async () => initialized,
    initialize: async () => {
      throw new Error("should_not_run_twice");
    },
    whenAlreadyInitialized: () => "already-ready",
  });
  assert.equal(secondSkip.skipped, true);
  assert.equal(secondSkip.value, "already-ready");
});

test("R5 refusal: recover is absent from live catalog and refused for both delegated staff and Verified Owner", () => {
  assert.equal(isRecoveryRegisteredInLiveCatalog(), false);

  for (const isVerifiedOwner of [false, true]) {
    const verdict = refuseR5RecoveryAttempt({
      action: "recover",
      actorUserId: isVerifiedOwner ? 1 : 7,
      isVerifiedOwner,
      sourceCommandId: "cmd-src-001",
      sourceEvidenceDigest: "sha256:abcdef",
    });
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.status, 403);
    assert.equal(verdict.code, "r5_recover_forbidden");
    assert.equal(verdict.mutatedRows, 0);
    assert.equal(verdict.preservedSourceCommandId, "cmd-src-001");
    assert.equal(verdict.preservedEvidenceDigest, "sha256:abcdef");
    assert.equal(verdict.catalogContainsRecover, false);
  }
});

test("H2-H4 restore guards: maintenance login refusal, hold cookie refusal, source-realm rejection, sealed target refusal", () => {
  resetRestoreTargetStateForTesting("target-realm-2");

  // Ready target rejects overwrite restore
  const readyRefusal = assertTargetAcceptsRestore({ targetHasExistingData: true, targetPhase: "ready" });
  assert.equal(readyRefusal.ok, false);
  if (!readyRefusal.ok) {
    assert.equal(readyRefusal.status, 409);
    assert.equal(readyRefusal.code, "target_already_ready_or_sealed");
  }

  // H2: Login refused during hold / replaying / unsealed_restored
  for (const phase of ["hold", "replaying", "unsealed_restored"] as const) {
    setRestoreTargetStateForDrill({ phase, sourceRealmId: "source-realm-1" });
    const loginCheck = checkLoginDuringRestore();
    assert.equal(loginCheck.allowed, false);
    if (!loginCheck.allowed) {
      assert.equal(loginCheck.status, 503);
      assert.equal(loginCheck.code, "restore_maintenance_mode");
    }
  }

  // H3: Legacy cookie and direct write rejected during hold
  setRestoreTargetStateForDrill({ phase: "hold", sourceRealmId: "source-realm-1" });
  const holdCheck = checkSessionDuringRestore({
    session: null,
    isLegacyCookie: true,
    isDirectWrite: true,
  });
  assert.equal(holdCheck.allowed, false);
  if (!holdCheck.allowed) {
    assert.equal(holdCheck.status, 503);
    assert.equal(holdCheck.code, "restore_hold_active");
  }

  // H4: Source-realm canonical cookie rejected on unsealed restored target
  setRestoreTargetStateForDrill({ phase: "unsealed_restored", sourceRealmId: "source-realm-1" });
  const sourceCookieCheck = checkSessionDuringRestore({
    session: null,
    sessionRealmId: "source-realm-1",
  });
  assert.equal(sourceCookieCheck.allowed, false);
  if (!sourceCookieCheck.allowed) {
    assert.equal(sourceCookieCheck.status, 401);
    assert.equal(sourceCookieCheck.code, "source_realm_cookie_rejected");
  }

  // Sealed target allows matching realm and rejects cross-realm
  setRestoreTargetStateForDrill({ phase: "sealed", sealDigest: "syn-seal-123" });
  assert.equal(checkLoginDuringRestore().allowed, true);
  assert.equal(checkSessionDuringRestore({ session: null, sessionRealmId: "target-realm-2" }).allowed, true);
  assert.equal(checkSessionDuringRestore({ session: null, sessionRealmId: "source-realm-1" }).allowed, false);

  resetRestoreTargetStateForTesting();
});

test("Item A: doctorCommissionChangeOn records append-only history rows for previous and next doctor parties in-transaction", async () => {
  const inserted: Array<{ partyId: number; percent: number; config: string | null; source: string; actor: string }> = [];
  const fakeClient: Pick<DbClient, "query"> = {
    async query<T = unknown>(sql: string, values?: unknown[]): Promise<QueryResult<T>> {
      if (sql.includes("to_regclass")) {
        return { rows: [{ tbl: "doctor_commission_history" } as T], rowCount: 1 };
      }
      if (sql.includes("SELECT commission_config FROM users")) {
        return { rows: [{ commission_config: JSON.stringify({ defaultPercent: 45 }) } as T], rowCount: 1 };
      }
      if (sql.includes("FROM parties")) {
        return {
          rows: [
            { id: 10, kind: "doctor", commission_percent: "35.00" },
            { id: 20, kind: "doctor", commission_percent: "40.00" },
          ] as T[],
          rowCount: 2,
        };
      }
      if (sql.includes("INSERT INTO doctor_commission_history")) {
        inserted.push({
          partyId: Number(values?.[0]),
          percent: Number(values?.[1]),
          config: (values?.[2] as string | null) ?? null,
          source: String(values?.[3]),
          actor: String(values?.[5]),
        });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  // No-op when unchanged
  const unchanged = await doctorCommissionChangeOn(fakeClient, {
    targetUserId: 5,
    previousPartyId: 10,
    nextPartyId: 10,
    actorUsername: "owner",
    reason: "same",
  });
  assert.deepEqual(unchanged.recordedPartyIds, []);

  // Re-linking from doctor 10 -> doctor 20
  const changed = await doctorCommissionChangeOn(fakeClient, {
    targetUserId: 5,
    previousPartyId: 10,
    nextPartyId: 20,
    actorUsername: "owner",
    reason: "نقل ربط الطبيب",
  });
  assert.deepEqual(changed.recordedPartyIds, [10, 20]);
  assert.equal(inserted.length, 2);
  assert.deepEqual(inserted[0], {
    partyId: 10,
    percent: 35,
    config: null,
    source: "party",
    actor: "owner",
  });
  assert.deepEqual(inserted[1], {
    partyId: 20,
    percent: 40,
    config: JSON.stringify({ defaultPercent: 45 }),
    source: "advanced",
    actor: "owner",
  });
});

test("M0-M5 readiness report honestly flags NOT_READY_FOR_PRODUCTION and confirms safeguards", () => {
  resetLegacyInitFenceForTesting();
  resetRestoreTargetStateForTesting();
  const report = buildStaffCutoverReadinessReport();
  assert.equal(report.verdict, "NOT_READY_FOR_PRODUCTION");
  assert.equal(report.safeguards.d1LegacyInitFence.implemented, true);
  assert.equal(report.safeguards.r5RecoveryRefusal.recoverAbsentFromCatalog, true);
  assert.equal(report.safeguards.itemAAccountEditor.commissionSideEffectWired, true);
  assert.equal(report.safeguards.itemBClaimsV3.liveActivationMilestone, "M4");
  assert.ok(report.stats.registeredApiRoutes > 100);
  assert.ok(report.migrationReservations.some((m) => m.range === "0087"));
  assert.ok(report.openOwnerDecisions.some((d) => d.id === "slice-93c-invoice-correct-ceiling"));
  const m2 = report.milestones.find((m) => m.id === "M2");
  assert.equal(m2?.status, "verified_local");
  const m5 = report.milestones.find((m) => m.id === "M5");
  assert.equal(m5?.status, "pending_external");
});

test("M2 live capability helpers enforce active status, owner authority, revocation, and omitKeys never zeroes money", () => {
  const inactiveOwner = {
    isActive: false,
    isOwner: true,
    effective: { "finance.clinic_totals.view": true },
  } as unknown as LiveStaffAccessSnapshot;
  assert.equal(hasAnyLiveCap(inactiveOwner, ["finance.clinic_totals.view"]), false);
  assert.equal(hasAllLiveCaps(inactiveOwner, ["finance.clinic_totals.view"]), false);

  const activeOwner = {
    isActive: true,
    isOwner: true,
    effective: {},
  } as unknown as LiveStaffAccessSnapshot;
  assert.equal(hasAnyLiveCap(activeOwner, ["settings.finance.edit"]), true);
  assert.equal(hasAllLiveCaps(activeOwner, ["finance.payments.refund", "finance.payments.collect"]), true);

  const scopedStaff = {
    isActive: true,
    isOwner: false,
    effective: {
      "finance.payments.collect": true,
      "finance.payments.refund": false,
    },
  } as unknown as LiveStaffAccessSnapshot;
  assert.equal(hasAnyLiveCap(scopedStaff, ["finance.payments.collect", "finance.payments.refund"]), true);
  assert.equal(hasAllLiveCaps(scopedStaff, ["finance.payments.collect", "finance.payments.refund"]), false);
  assert.equal(hasAnyLiveCap(scopedStaff, ["finance.payments.refund"]), false);

  const partyRow = { id: 4, name: "د. سارة", commissionPercent: 35, balanceMinor: 12000 };
  const sanitized = omitKeys(partyRow, ["commissionPercent", "balanceMinor"]);
  assert.equal("commissionPercent" in sanitized, false);
  assert.equal("balanceMinor" in sanitized, false);
  assert.equal(sanitized.name, "د. سارة");
});

function walkRouteFiles(dir: string, relBase = ""): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkRouteFiles(abs, rel));
    } else if (entry.name === "route.ts") {
      results.push(rel);
    }
  }
  return results.sort();
}

test("M2 exhaustive audit: 100% of non-AI staff API routes enforce live governance checks with zero raw-role-only routes remaining", () => {
  const apiRoot = join(process.cwd(), "app/api");
  const allRoutes = walkRouteFiles(apiRoot, "app/api");
  const excludedExact = new Set([
    "app/api/auth/login/route.ts",
    "app/api/auth/logout/route.ts",
    "app/api/auth/setup/route.ts",
    "app/api/auth/password/route.ts",
    "app/api/book/route.ts",
    "app/api/branding/login-photo/route.ts",
    "app/api/checkin/route.ts",
    "app/api/display/route.ts",
    "app/api/health/route.ts",
    "app/api/ping/route.ts",
  ]);
  const excludedPrefixes = [
    "app/api/ai/",
    "app/api/portal/",
    "app/api/webhooks/",
    "app/api/internal/",
  ];
  const liveGuardRe =
    /(requireLiveGovernanceAccess|resolveLiveStaffAccess|hasLiveCapability|canExportLiveTable|canAccessLiveUnifiedReport|authorizeUserAccountMutation|resolveCommissionViewer|readPatientResponsibilitySettings|guardPatient|familyWriter)\(/;

  const unguarded: string[] = [];
  let auditedStaffCount = 0;

  for (const relPath of allRoutes) {
    if (excludedExact.has(relPath) || excludedPrefixes.some((prefix) => relPath.startsWith(prefix))) {
      continue;
    }
    auditedStaffCount += 1;
    const src = readFileSync(join(process.cwd(), relPath), "utf8");
    if (!liveGuardRe.test(src)) {
      unguarded.push(relPath);
    }
  }

  assert.ok(auditedStaffCount >= 250, `Expected >=250 staff routes audited, got ${auditedStaffCount}`);
  assert.deepEqual(unguarded, [], `Unguarded non-AI staff routes remain: ${unguarded.join(", ")}`);

  // Spot-check Antigravity M2_ROUTE_CAPABILITY_MAP security policies:
  // 1. Owner-only system admin / backup / import / reset / AI settings routes
  for (const ownerRoute of [
    "app/api/patients/import/route.ts",
    "app/api/patients/import/legacy/route.ts",
    "app/api/settings/reset/route.ts",
    "app/api/settings/ai/route.ts",
    "app/api/settings/messaging/route.ts",
    "app/api/settings/backup/route.ts",
    "app/api/settings/production-backup/route.ts",
    "app/api/backup/full/route.ts",
  ]) {
    const src = readFileSync(join(process.cwd(), ownerRoute), "utf8");
    assert.match(src, /(ownerOnly:\s*true|isOwner)/, `${ownerRoute} must enforce owner-only access`);
    assert.match(src, /NO_STORE_HEADERS/, `${ownerRoute} must emit NO_STORE_HEADERS`);
  }

  // 2. FX & finance-setting value omission without financial capability
  const readinessSrc = readFileSync(join(process.cwd(), "app/api/settings/readiness/route.ts"), "utf8");
  assert.match(readinessSrc, /settings\.finance\.edit/, "settings/readiness must gate FX figures by financial capability");
  assert.match(readinessSrc, /NO_STORE_HEADERS/, "settings/readiness must emit NO_STORE_HEADERS");

  const historySrc = readFileSync(join(process.cwd(), "app/api/settings/history/route.ts"), "utf8");
  assert.match(historySrc, /omitKeys\(entry,\s*\["before",\s*"after"\]\)/, "settings/history must omit before/after on finance keys without financial capability");
  assert.match(historySrc, /NO_STORE_HEADERS/, "settings/history must emit NO_STORE_HEADERS");
});
