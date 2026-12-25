/**
 * B2 — Ready-State Account Creation from HR Unified Onboarding (PostgreSQL 18 Isolated Acceptance).
 *
 * Proves end-to-end on an isolated PostgreSQL 18 database with all registered migrations
 * + canonical 0076 + identity substrate + runtime v2/B2 schema + sealed `ready` state:
 *   1. Create new employee with login account after canonical `ready` seal (explicit ID links,
 *      `canonical` mode, `pending` / `none` / `{}` initial capability document, atomic B2 subject
 *      & binding event, zero secrets in audit/receipts).
 *   2. Create new doctor with login account + doctor party + commission policy + schedule after
 *      `ready` seal: preserves commission policy view & calculation AND keeps pre-existing live
 *      canonical sessions of other staff/owner valid (per-account `boundRegistryRevision`).
 *   3. Link an existing canonical account & party by explicit IDs without duplicating `users` or
 *      `staff_identity_subjects` (even when same-name records exist).
 *   4. Keep creating an `hr_staff` profile without a login account (`account.mode = "none"`) working.
 *   5. Reject unauthorized role / missing `staff.accounts.create` / non-owner `admin` escalation
 *      / payload privilege-smuggling (`403`).
 *   6. Reject attempts touching the Protected Sovereign Owner (`403`).
 *   7. Partial / mid-transaction failure rolls back 100% cleanly (zero orphan `users`,
 *      `staff_identity_*`, `registry_revision`, `parties`, `hr_staff`, or `audit_log`).
 *   8. Two simultaneous clicks (identical `idempotencyKey` replay + concurrent conflicting username).
 *   9. Keep `409 ready_account_create_requires_b2` on legacy / unsupported paths (`POST /api/users`,
 *      legacy Studio session token on canonical DB, programmatic non-session call, and unsealed DB).
 *
 * Synthetic data and isolated database ONLY.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSessionToken, hashPassword, SESSION_COOKIE } from "../../lib/auth";
import { loadDoctorEffectiveCommissionPoliciesWith } from "../../lib/doctor-commission-policy-view";
import {
  commitHrUnifiedOnboarding,
  type HrOnboardingActor,
} from "../../lib/hr-unified-onboarding";
import { migrate } from "../../lib/migrations";
import { issueDurableStaffSessionIn } from "../../lib/staff-durable-issuer";
import {
  readVerifiedDurableSession,
  revalidateVerifiedDurableSession,
} from "../../lib/staff-durable-session";
import { staffIdentitySubstrateSql } from "../../lib/staff-identity-substrate-schema.mjs";
import {
  bindStaffAccountIncarnation,
  initializeStaffIdentitySubstrate,
} from "../../lib/staff-identity-substrate.mjs";
import { withStaffOperation } from "../../lib/staff-operation-runtime";
import { staffRuntimeSchemaSql } from "../../lib/staff-runtime-schema.mjs";
import { capabilityDocument, waitForBlockedBy } from "./_canonical-ready-fixture";
import { updateStaffCapabilitiesIn } from "../../lib/staff-capability-editor";
import { changeCanonicalStaffServiceLifecycleIn } from "../../lib/canonical-staff-service-lifecycle";
import { admitCanonicalStaffSessionIn } from "../../lib/staff-session-admission";
import { readHrIdentitySources } from "../../lib/hr-identity-sources";
import { buildPersonIdentityPlan } from "../../lib/hr-person-identity-plan";
import { reconcileDecisionKey } from "../../lib/hr-identity-preview-shared";
import { applyCanonicalPersonIdentityPlanIn, handleHrIdentityReconcilePost } from "../../lib/hr-stage3-route-handlers";
import { changeCanonicalHrAccountLinkIn } from "../../lib/canonical-hr-account-link";
import {
  adminClient,
  assertRealPostgresUrl,
  createIsolatedDatabase,
  dropPublicSchema,
  rawPool,
  stubPostgresEnv,
  TEST_DATABASE_URL,
} from "./_setup";

let activeCookieToken: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === SESSION_COOKIE && activeCookieToken ? { name, value: activeCookieToken } : undefined,
  }),
  headers: async () => new Headers(),
}));

assertRealPostgresUrl();
stubPostgresEnv();

const ORIGINAL_DB_URL = TEST_DATABASE_URL;
const ISOLATED_DB_NAME = "aqlan_hr_b2_ready_onboarding";

let isolatedUrl = "";
const db = await import("../../lib/db");
const onboardingRoute = await import("../../app/api/hr/onboarding/route");
const usersRoute = await import("../../app/api/users/route");

interface SeededIds {
  ownerUserId: number;
  ownerStaffId: number;
  delegatedCreatorId: number;
  hrNoAccountCreateId: number;
  receptionViewerId: number;
  existingUnlinkedDoctorUserId: number;
  existingUnlinkedDoctorPartyId: number;
  sameNameDecoyPartyId: number;
  historicalDoctorPartyId: number;
}

let ids!: SeededIds;

async function loginCanonical(username: string, password: string) {
  const outcome = await issueDurableStaffSessionIn(db.getPool(), "public", {
    username,
    password,
    headers: new Headers(),
  });
  expect(outcome.kind).toBe("issued");
  if (outcome.kind !== "issued") throw new Error(`Expected issued session for ${username}`);
  const handle = readVerifiedDurableSession(outcome.token);
  expect(handle).not.toBeNull();
  return { token: outcome.token, handle: handle! };
}

async function postOnboardingAs(token: string | undefined, payload: Record<string, unknown>) {
  const prev = activeCookieToken;
  activeCookieToken = token;
  try {
    return await onboardingRoute.POST(
      new Request("http://127.0.0.1:3000/api/hr/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  } finally {
    activeCookieToken = prev;
  }
}

async function getOnboardingAs(token: string | undefined) {
  const prev = activeCookieToken;
  activeCookieToken = token;
  try {
    return await onboardingRoute.GET();
  } finally {
    activeCookieToken = prev;
  }
}

async function postLegacyUsersAs(token: string | undefined, payload: Record<string, unknown>) {
  const prev = activeCookieToken;
  activeCookieToken = token;
  try {
    return await usersRoute.POST(
      new Request("http://127.0.0.1:3000/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  } finally {
    activeCookieToken = prev;
  }
}

beforeAll(async () => {
  isolatedUrl = await createIsolatedDatabase(ISOLATED_DB_NAME);
  process.env.DATABASE_URL = isolatedUrl;
  process.env.TEST_DATABASE_URL = isolatedUrl;
  process.env.SESSION_SECRET = "synthetic-hr-b2-ready-onboarding-secret-0123456789";
  process.env.SKIP_SEED = "true";

  await db.resetPoolForTesting();
  await dropPublicSchema(isolatedUrl);

  const setupPool = rawPool(isolatedUrl);
  try {
    await migrate(setupPool, { apply: true });
    await db.ensureSchema();

    const pwOwner = await hashPassword("SynOwnerPass#2026");
    const pwCreator = await hashPassword("SynCreatorPass#2026");
    const pwHrOnly = await hashPassword("SynHrOnlyPass#2026");
    const pwReception = await hashPassword("SynReceptionPass#2026");
    const pwExistingDoc = await hashPassword("SynExistingDocPass#2026");

    // Seed synthetic parties (historical doctor + existing unlinked doctor + same-name decoy party)
    const {
      rows: [histParty],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO parties (name, kind, phone, commission_percent, is_active)
       VALUES ('د. ماجد التاريخي الاصطناعي', 'doctor', '770000111', 40, TRUE)
       RETURNING id`,
    );
    await setupPool.query(
      `INSERT INTO doctor_commission_history (party_id, effective_from, source, percent, config, recorded_by, reason)
       VALUES ($1, '2026-01-01T00:00:00Z', 'advanced', 40, $2::jsonb, 'syn-seed', 'سجل عمولة تاريخي اصطناعي')`,
      [
        histParty.id,
        JSON.stringify({
          calculationMode: "percentage",
          defaultPercent: 40,
          categoryRates: {},
          serviceRates: {},
          customServiceRates: [],
          deductLabCost: false,
          deductMaterialCost: false,
          basis: "collected_cash",
        }),
      ],
    );

    const {
      rows: [decoyParty],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO parties (name, kind, phone, commission_percent, is_active)
       VALUES ('د. لينا التوأم الاصطناعي', 'doctor', '770000221', 15, TRUE)
       RETURNING id`,
    );
    const {
      rows: [targetExistingDocParty],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO parties (name, kind, phone, commission_percent, is_active)
       VALUES ('د. لينا التوأم الاصطناعي', 'doctor', '770000222', 30, TRUE)
       RETURNING id`,
    );

    // Seed pre-cutover accounts
    const {
      rows: [ownerUser],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('syn.b2.owner', 'المالك الاصطناعي المختوم', $1, 'admin', TRUE, $2)
       RETURNING id`,
      [pwOwner, JSON.stringify(capabilityDocument({}))],
    );

    const {
      rows: [ownerStaff],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO hr_staff (full_name, job_title, department, work_status, contract_kind, user_id, user_linked_at, identity_revision, created_by)
       VALUES ('المالك الاصطناعي المختوم', 'مالك العيادة', 'other', 'active', 'unspecified', $1, NOW(), 1, 'syn.b2.owner')
       RETURNING id`,
      [ownerUser.id],
    );

    const {
      rows: [creatorUser],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('syn.b2.hr.creator', 'مسؤول موارد مخوّل بإنشاء الحسابات', $1, 'reception', TRUE, $2)
       RETURNING id`,
      [
        pwCreator,
        JSON.stringify(
          capabilityDocument({
            grants: {
              "hr.directory.view": true,
              "hr.staff.manage": true,
              "staff.view": true,
              "staff.accounts.create": true,
            },
          }),
        ),
      ],
    );

    const {
      rows: [hrOnlyUser],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('syn.b2.hr.noacc', 'مسؤول موارد بدون إنشاء حسابات', $1, 'reception', TRUE, $2)
       RETURNING id`,
      [
        pwHrOnly,
        JSON.stringify(
          capabilityDocument({
            grants: {
              "hr.directory.view": true,
              "hr.staff.manage": true,
            },
          }),
        ),
      ],
    );

    const {
      rows: [receptionViewer],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, is_active, permissions)
       VALUES ('syn.b2.reception', 'موظف استقبال عادي', $1, 'reception', TRUE, $2)
       RETURNING id`,
      [
        pwReception,
        JSON.stringify(
          capabilityDocument({
            grants: {
              "staff.view": true,
            },
          }),
        ),
      ],
    );

    const {
      rows: [existingDocUser],
    } = await setupPool.query<{ id: number }>(
      `INSERT INTO users (username, display_name, password_hash, role, party_id, is_active, permissions)
       VALUES ('dr.lina.existing', 'د. لينا التوأم الاصطناعي', $1, 'doctor', $2, TRUE, $3)
       RETURNING id`,
      [
        pwExistingDoc,
        targetExistingDocParty.id,
        JSON.stringify(
          capabilityDocument({
            grants: { "clinical.visits.document": true },
            patientScope: "own",
            appointmentScope: "own",
          }),
        ),
      ],
    );

    // Execute canonical cutover + sovereign owner appointment + `ready` seal
    const c = await setupPool.connect();
    try {
      await c.query(
        readFileSync(new URL("../fixtures/staff-identity/frozen-0076.sql", import.meta.url), "utf8"),
      );
      await c.query(staffIdentitySubstrateSql("public"));
      await c.query("BEGIN");
      let head = await initializeStaffIdentitySubstrate(c, "public");
      const allUsers = (await c.query<{ id: number }>("SELECT id FROM users ORDER BY id")).rows;
      for (const u of allUsers) {
        head = await bindStaffAccountIncarnation(
          c,
          {
            userId: u.id,
            currentSubjectId: null,
            expected: { generationId: head.generationId, registryRevision: head.registryRevision },
          },
          "public",
        );
      }
      await c.query("COMMIT");
      await c.query(staffRuntimeSchemaSql("public"));
      await c.query("BEGIN");
      await c.query("UPDATE users SET authorization_mode = 'canonical'");
      await c.query(
        `UPDATE staff_authority_control
            SET state = 'prepared',
                pending_owner_user_id = $1,
                conversion_digest = repeat('b', 64),
                recovery_reference = 'synthetic-b2-ready-fixture'
          WHERE singleton`,
        [ownerUser.id],
      );
      await c.query(
        `UPDATE staff_authority_control
            SET state = 'active',
                owner_user_id = $1,
                pending_owner_user_id = NULL
          WHERE singleton`,
        [ownerUser.id],
      );
      await c.query("COMMIT");
      await c.query(
        `UPDATE staff_identity_state
            SET status = 'ready',
                ready_owner_subject_id = (SELECT subject_id FROM staff_identity_current WHERE user_id = $1),
                ready_control_epoch = (SELECT binding_epoch FROM staff_authority_control)
          WHERE singleton`,
        [ownerUser.id],
      );
    } finally {
      c.release();
    }

    ids = {
      ownerUserId: ownerUser.id,
      ownerStaffId: ownerStaff.id,
      delegatedCreatorId: creatorUser.id,
      hrNoAccountCreateId: hrOnlyUser.id,
      receptionViewerId: receptionViewer.id,
      existingUnlinkedDoctorUserId: existingDocUser.id,
      existingUnlinkedDoctorPartyId: targetExistingDocParty.id,
      sameNameDecoyPartyId: decoyParty.id,
      historicalDoctorPartyId: histParty.id,
    };
  } finally {
    await setupPool.end();
  }

  await db.resetPoolForTesting();
}, 120_000);

afterAll(async () => {
  await db.resetPoolForTesting();
  process.env.DATABASE_URL = ORIGINAL_DB_URL;
  process.env.TEST_DATABASE_URL = ORIGINAL_DB_URL;
  const admin = adminClient("postgres");
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${ISOLATED_DB_NAME} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}, 60_000);

describe("B2 — Ready-State HR Account Creation & Per-Account Binding (PG18)", () => {
  it("1) creates a new employee with login account after canonical ready seal with pending/zero-grant document and zero secrets in audit", async () => {
    const pool = db.getPool();
    const creator = await loginCanonical("syn.b2.hr.creator", "SynCreatorPass#2026");

    // GET catalog shows canonical mode with B2 account creation unlocked for authorized creator
    const catRes = await getOnboardingAs(creator.token);
    expect(catRes.status).toBe(200);
    const catalog = await catRes.json();
    expect(catalog.staffEntryMode).toBe("canonical");
    expect(catalog.b2AccountCreateReserved).toBe(false);
    expect(catalog.canCreateAccounts).toBe(true);
    expect(catalog.canCreateAdminAccounts).toBe(false);

    const stateBefore = (
      await pool.query<{
        registry_revision: string;
        generation_id: string;
        ready_owner_subject_id: string;
        ready_control_epoch: string;
      }>(
        "SELECT registry_revision::text, generation_id::text, ready_owner_subject_id::text, ready_control_epoch::text FROM staff_identity_state WHERE singleton",
      )
    ).rows[0]!;

    const empSecretPassword = "EmpB2Secret#Pass2026";
    const employeePayload = {
      personKind: "staff",
      staff: {
        mode: "create_new",
        fullName: "نادر الموظف الاصطناعي",
        jobTitle: "موظف استقبال",
        department: "secretariat",
        phone: "771234560",
        hireDate: "2026-12-01",
        contractKind: "salary",
        salaryAmountMinor: 250000,
        salaryCurrency: "YER",
        salaryPeriod: "monthly",
        salaryEffectiveOn: "2026-12-01",
      },
      account: {
        mode: "create_new",
        username: "emp.nader.b2",
        displayName: "نادر الموظف الاصطناعي",
        password: empSecretPassword,
        role: "reception",
        branch: "المركز الرئيسي",
      },
      party: {
        mode: "create_new",
        kind: "employee",
        name: "نادر الموظف الاصطناعي",
        confirmNewParty: true,
      },
      reason: "تعيين موظف استقبال جديد بعد ختم الهوية",
    };

    const previewRes = await postOnboardingAs(creator.token, { ...employeePayload, mode: "preview" });
    expect(previewRes.status).toBe(200);
    const previewBody = await previewRes.json();
    expect(previewBody.b2AccountCreateReserved).toBe(false);
    expect(previewBody.readyToCommit).toBe(true);

    const commitRes = await postOnboardingAs(creator.token, {
      ...employeePayload,
      mode: "commit",
      idempotencyKey: "onb-b2-emp-nader-001",
      confirmedPlan: true,
    });
    expect(commitRes.status).toBe(201);
    const receipt = await commitRes.json();
    expect(receipt).toMatchObject({
      ok: true,
      replayed: false,
      identityRevision: 1,
    });
    expect(receipt.staffId).toBeGreaterThan(0);
    expect(receipt.userId).toBeGreaterThan(0);
    expect(receipt.partyId).toBeGreaterThan(0);

    // Verify canonical user row + initial pending zero-grant capability document
    const {
      rows: [userRow],
    } = await pool.query<{
      username: string;
      role: string;
      is_active: boolean;
      authorization_mode: string;
      party_id: number | null;
      permissions: string;
    }>(
      "SELECT username, role, is_active, authorization_mode, party_id, permissions FROM users WHERE id = $1",
      [receipt.userId],
    );
    expect(userRow).toMatchObject({
      username: "emp.nader.b2",
      role: "reception",
      is_active: true,
      authorization_mode: "canonical",
      party_id: null,
    });
    expect(JSON.parse(userRow.permissions)).toEqual({
      schemaVersion: 2,
      revision: 1,
      confirmation: "pending",
      patientScope: "none",
      appointmentScope: "none",
      grants: {},
    });

    // Verify B2 identity binding incremented global registry_revision by +1 without touching generation/owner/control
    const stateAfter = (
      await pool.query<{
        status: string;
        registry_revision: string;
        generation_id: string;
        ready_owner_subject_id: string;
        ready_control_epoch: string;
      }>(
        "SELECT status, registry_revision::text, generation_id::text, ready_owner_subject_id::text, ready_control_epoch::text FROM staff_identity_state WHERE singleton",
      )
    ).rows[0]!;
    const expectedNextRev = (BigInt(stateBefore.registry_revision) + 1n).toString();
    expect(stateAfter).toEqual({
      status: "ready",
      registry_revision: expectedNextRev,
      generation_id: stateBefore.generation_id,
      ready_owner_subject_id: stateBefore.ready_owner_subject_id,
      ready_control_epoch: stateBefore.ready_control_epoch,
    });

    const {
      rows: [currentBind],
    } = await pool.query<{ subject_id: string; bound_registry_revision: string }>(
      "SELECT subject_id::text, bound_registry_revision::text FROM staff_identity_current WHERE user_id = $1",
      [receipt.userId],
    );
    expect(currentBind.bound_registry_revision).toBe(expectedNextRev);

    // Explicit ID links verified in hr_staff_account_links & hr_staff_party_links
    const accLink = await pool.query(
      "SELECT 1 FROM hr_staff_account_links WHERE staff_id = $1 AND user_id = $2 AND closed_at IS NULL",
      [receipt.staffId, receipt.userId],
    );
    expect(accLink.rowCount).toBe(1);
    const partyLink = await pool.query(
      "SELECT 1 FROM hr_staff_party_links WHERE staff_id = $1 AND party_id = $2 AND closed_at IS NULL",
      [receipt.staffId, receipt.partyId],
    );
    expect(partyLink.rowCount).toBe(1);

    // Newly created employee can sign in (v3 claims), and holds ZERO effective capabilities until owner confirms
    const empLogin = await loginCanonical("emp.nader.b2", empSecretPassword);
    const empClaims = revalidateVerifiedDurableSession(empLogin.handle)!;
    expect(empClaims.durableIdentity).toMatchObject({
      schemaVersion: 3,
      boundRegistryRevision: expectedNextRev,
    });
    await expect(
      withStaffOperation(pool, empLogin.handle, "staff.view", async () => "denied"),
    ).rejects.toThrow("STAFF_OPERATION_CAPABILITY_DENIED");

    // Zero secrets leaked in audit_log, hr_identity_events, or hr_onboarding_runs
    const audits = await pool.query<{ action: string; details: unknown }>(
      "SELECT action, details FROM audit_log WHERE entity_id IN ($1, $2) ORDER BY id",
      [String(receipt.userId), String(receipt.staffId)],
    );
    expect(audits.rows.some((r) => r.action === "staff.account.create")).toBe(true);
    expect(audits.rows.some((r) => r.action === "hr.onboarding.complete")).toBe(true);
    const serializedAudit = JSON.stringify(audits.rows) + JSON.stringify(receipt);
    expect(serializedAudit).not.toContain(empSecretPassword);
    expect(serializedAudit).not.toMatch(/scrypt:|password_hash|passwordHash|credentialVersion/i);
  });

  it("2) creates a new doctor with login account + doctor party + commission policy after seal without invalidating existing live sessions, and preserves commission calculation & historical records", async () => {
    const pool = db.getPool();

    // Open TWO live sessions BEFORE creating the new doctor
    const liveOwnerBefore = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");
    const liveReceptionBefore = await loginCanonical("syn.b2.reception", "SynReceptionPass#2026");

    const docPassword = "DrB2Ortho#Secret2026";
    const commitRes = await postOnboardingAs(liveOwnerBefore.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-doc-ortho-001",
      confirmedPlan: true,
      personKind: "doctor",
      staff: {
        mode: "create_new",
        fullName: "د. طارق التقويم الاصطناعي",
        jobTitle: "أخصائي تقويم",
        department: "doctors",
        phone: "772223334",
        hireDate: "2026-12-01",
        contractKind: "commission",
      },
      account: {
        mode: "create_new",
        username: "dr.tareq.b2",
        password: docPassword,
        role: "doctor",
        specialty: "تقويم الأسنان",
        branch: "المركز الرئيسي",
      },
      party: {
        mode: "create_new",
        kind: "doctor",
        name: "د. طارق التقويم الاصطناعي",
        commissionPercent: 35,
        commissionBasis: "collected_cash",
        confirmNewParty: true,
      },
      schedule: {
        shiftStartTime: "09:00",
        shiftEndTime: "16:00",
        workingDays: [6, 0, 1, 2, 3],
        effectiveFrom: "2026-12-01",
      },
      reason: "إضافة طبيب تقويم جديد بعد ختم الهوية",
    });

    expect(commitRes.status).toBe(201);
    const docReceipt = await commitRes.json();
    expect(docReceipt.userId).toBeGreaterThan(0);
    expect(docReceipt.partyId).toBeGreaterThan(0);
    expect(docReceipt.scheduleId).toBeGreaterThan(0);

    // CRITICAL B2 INVARIANT: Pre-existing live sessions of Owner and Receptionist MUST remain valid!
    await expect(
      withStaffOperation(pool, liveOwnerBefore.handle, "staff.view", async () => "owner-still-live"),
    ).resolves.toBe("owner-still-live");
    await expect(
      withStaffOperation(pool, liveReceptionBefore.handle, "staff.view", async () => "reception-still-live"),
    ).resolves.toBe("reception-still-live");

    // New doctor can sign in immediately with provider tuple bound to the new doctor party
    const docSession = await loginCanonical("dr.tareq.b2", docPassword);
    const docClaims = revalidateVerifiedDurableSession(docSession.handle)!;
    expect(docClaims.durableIdentity.provider).toMatchObject({
      partyId: docReceipt.partyId,
    });

    // Commission policy view & calculation remain 100% intact for both the new doctor AND historical doctor
    const policies = await loadDoctorEffectiveCommissionPoliciesWith(pool);
    expect(policies.get(docReceipt.partyId)).toMatchObject({
      doctorPartyId: docReceipt.partyId,
      status: "resolved",
      generalPercent: 35,
      basis: "collected_cash",
      mode: "percentage",
    });
    expect(policies.get(ids.historicalDoctorPartyId)).toMatchObject({
      doctorPartyId: ids.historicalDoctorPartyId,
      status: "resolved",
      generalPercent: 40,
      basis: "collected_cash",
    });

    // Verify real commissionReport math on synthetic collected invoice for the newly onboarded doctor
    const {
      rows: [synPatient],
    } = await pool.query<{ id: number }>(
      `INSERT INTO patients (patient_number, full_name, phone)
       VALUES ('SYN-B2-0001', 'مريض فحص عمولة اصطناعي', '770999001')
       RETURNING id`,
    );
    const {
      rows: [synShift],
    } = await pool.query<{ id: number }>(
      `INSERT INTO cashier_shifts (opened_by)
       VALUES ('syn.b2.owner')
       RETURNING id`,
    );
    const {
      rows: [synInvoice],
    } = await pool.query<{ id: number }>(
      `INSERT INTO invoices (invoice_number, patient_id, total_minor, discount_minor, base_currency, status, created_by)
       VALUES ('INV-SYN-B2-001', $1, 100000, 0, 'YER', 'paid', 'syn.b2.owner')
       RETURNING id`,
      [synPatient.id],
    );
    await pool.query(
      `INSERT INTO invoice_items (invoice_id, doctor_id, description, quantity, unit_price_minor, total_minor)
       VALUES ($1, $2, 'جلسة تقويم اصطناعية', 1, 100000, 100000)`,
      [synInvoice.id, docReceipt.partyId],
    );
    await pool.query(
      `INSERT INTO payments (receipt_number, invoice_id, patient_id, shift_id, kind, amount_minor, currency, exchange_rate, base_amount_minor, method, created_by)
       VALUES ('REC-SYN-B2-001', $1, $2, $3, 'payment', 100000, 'YER', 1, 100000, 'cash', 'syn.b2.owner')`,
      [synInvoice.id, synPatient.id, synShift.id],
    );

    const report = await db.commissionReport("2020-01-01", "2030-12-31", undefined, pool);
    const docCommissionRow = report.find(
      (r) => r.doctorId === docReceipt.partyId && r.currency === "YER",
    );
    expect(docCommissionRow).toBeDefined();
    expect(docCommissionRow?.earnedMinor).toBe(35_000);
  });

  it("3) links an existing canonical account & party by explicit IDs without duplicating user or identity subject (ignoring same-name decoy)", async () => {
    const pool = db.getPool();
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");

    const countsBefore = (
      await pool.query<{ users: number; subjects: number; events: number; rev: string }>(
        `SELECT (SELECT count(*)::int FROM users) AS users,
                (SELECT count(*)::int FROM staff_identity_subjects) AS subjects,
                (SELECT count(*)::int FROM staff_identity_binding_events) AS events,
                (SELECT registry_revision::text FROM staff_identity_state WHERE singleton) AS rev`,
      )
    ).rows[0]!;

    const res = await postOnboardingAs(owner.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-link-existing-lina-001",
      confirmedPlan: true,
      personKind: "doctor",
      staff: {
        mode: "create_new",
        fullName: "د. لينا التوأم الاصطناعي",
        jobTitle: "طبيبة تقويم",
        department: "doctors",
        contractKind: "commission",
      },
      account: {
        mode: "link_existing",
        userId: ids.existingUnlinkedDoctorUserId,
      },
      party: {
        mode: "link_existing",
        partyId: ids.existingUnlinkedDoctorPartyId,
      },
      reason: "ربط حساب وجهة قائمين بالمعرّفات الصريحة بلا تكرار",
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.userId).toBe(ids.existingUnlinkedDoctorUserId);
    expect(body.partyId).toBe(ids.existingUnlinkedDoctorPartyId);
    expect(body.partyId).not.toBe(ids.sameNameDecoyPartyId);

    const countsAfter = (
      await pool.query<{ users: number; subjects: number; events: number; rev: string }>(
        `SELECT (SELECT count(*)::int FROM users) AS users,
                (SELECT count(*)::int FROM staff_identity_subjects) AS subjects,
                (SELECT count(*)::int FROM staff_identity_binding_events) AS events,
                (SELECT registry_revision::text FROM staff_identity_state WHERE singleton) AS rev`,
      )
    ).rows[0]!;
    expect(countsAfter).toEqual(countsBefore);

    // Attempting to link the same already-claimed account to another staff profile fails with 409
    const dupRes = await postOnboardingAs(owner.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-link-existing-lina-dup",
      confirmedPlan: true,
      personKind: "doctor",
      staff: {
        mode: "create_new",
        fullName: "ملف مكرر اصطناعي",
        department: "doctors",
        contractKind: "commission",
      },
      account: {
        mode: "link_existing",
        userId: ids.existingUnlinkedDoctorUserId,
      },
      party: {
        mode: "link_existing",
        partyId: ids.sameNameDecoyPartyId,
      },
    });
    expect(dupRes.status).toBe(409);
  });

  it("4) keeps creating an HR staff profile without a login account (account.mode = none) working after seal even for HR manager without staff.accounts.create", async () => {
    const pool = db.getPool();
    const hrNoAcc = await loginCanonical("syn.b2.hr.noacc", "SynHrOnlyPass#2026");

    const usersBefore = Number((await pool.query("SELECT count(*) FROM users")).rows[0].count);
    const res = await postOnboardingAs(hrNoAcc.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-no-account-staff-001",
      confirmedPlan: true,
      personKind: "staff",
      staff: {
        mode: "create_new",
        fullName: "عامل خدمات بدون حساب دخول",
        jobTitle: "خدمات مساندة",
        department: "other",
        hireDate: "2026-12-01",
        contractKind: "salary",
        salaryAmountMinor: 120000,
        salaryCurrency: "YER",
        salaryPeriod: "monthly",
        salaryEffectiveOn: "2026-12-01",
      },
      account: { mode: "none" },
      party: { mode: "none" },
      reason: "ملف عمل فقط بدون حساب دخول",
    });

    expect(res.status).toBe(201);
    const receipt = await res.json();
    expect(receipt.staffId).toBeGreaterThan(0);
    expect(receipt.userId).toBeNull();
    expect(receipt.partyId).toBeNull();

    const usersAfter = Number((await pool.query("SELECT count(*) FROM users")).rows[0].count);
    expect(usersAfter).toBe(usersBefore);
  });

  it("5) rejects unauthorized roles, missing staff.accounts.create, non-owner admin creation, and payload privilege escalation with 403", async () => {
    const reception = await loginCanonical("syn.b2.reception", "SynReceptionPass#2026");
    const hrNoAcc = await loginCanonical("syn.b2.hr.noacc", "SynHrOnlyPass#2026");
    const delegatedCreator = await loginCanonical("syn.b2.hr.creator", "SynCreatorPass#2026");

    // 5A: Reception without hr.staff.manage -> 403 on GET and POST
    expect((await getOnboardingAs(reception.token)).status).toBe(403);
    expect(
      (
        await postOnboardingAs(reception.token, {
          mode: "preview",
          personKind: "staff",
          staff: { mode: "create_new", fullName: "محاولة غير مخولة", department: "other" },
          account: { mode: "none" },
        })
      ).status,
    ).toBe(403);

    // 5B: HR manager without staff.accounts.create trying create_new -> 403 account_create_forbidden
    const noCreateCapRes = await postOnboardingAs(hrNoAcc.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-forbid-no-create-cap",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "محاولة حساب بدون صلاحية", department: "secretariat" },
      account: {
        mode: "create_new",
        username: "unauth.acc.b2",
        password: "ValidPassword#123",
        role: "reception",
      },
      party: { mode: "none" },
    });
    expect(noCreateCapRes.status).toBe(403);
    expect((await noCreateCapRes.json()).code).toBe("account_create_forbidden");

    // 5C: Delegated creator (non-owner) trying to create role = 'admin' -> 403 admin_role_requires_owner
    const adminEscalateRes = await postOnboardingAs(delegatedCreator.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-forbid-admin-role",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "محاولة تصعيد مدير", department: "management" },
      account: {
        mode: "create_new",
        username: "escalated.admin.b2",
        password: "ValidPassword#123",
        role: "admin",
      },
      party: { mode: "none" },
    });
    expect(adminEscalateRes.status).toBe(403);
    expect((await adminEscalateRes.json()).code).toBe("admin_role_requires_owner");

    // 5D: Delegated creator trying to smuggle grants in request body -> 403 privilege_escalation_forbidden
    const smuggleGrantsRes = await postOnboardingAs(delegatedCreator.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-forbid-grant-smuggle",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "محاولة تهريب صلاحيات", department: "secretariat" },
      account: {
        mode: "create_new",
        username: "smuggle.grants.b2",
        password: "ValidPassword#123",
        role: "reception",
        grants: { "staff.permissions.edit": true },
      },
      party: { mode: "none" },
    });
    expect(smuggleGrantsRes.status).toBe(403);
    expect((await smuggleGrantsRes.json()).code).toBe("privilege_escalation_forbidden");
  });

  it("6) protects the Sovereign Owner account, staff binding, and username against any onboarding mutation (403)", async () => {
    const pool = db.getPool();
    const delegatedCreator = await loginCanonical("syn.b2.hr.creator", "SynCreatorPass#2026");
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");

    // 6A: Attempt to link existing Owner user ID to a new staff profile -> 403 protected_owner_immutable
    const linkOwnerRes = await postOnboardingAs(delegatedCreator.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-touch-owner-user",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "محاولة ربط حساب المالك", department: "management" },
      account: { mode: "link_existing", userId: ids.ownerUserId },
      party: { mode: "none" },
    });
    expect(linkOwnerRes.status).toBe(403);
    expect((await linkOwnerRes.json()).code).toBe("protected_owner_immutable");

    // 6B: Even via Owner session, attempting to mutate Owner's existing hr_staff binding via onboarding -> 403
    const touchOwnerStaffRes = await postOnboardingAs(owner.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-touch-owner-staff",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "use_existing", staffId: ids.ownerStaffId },
      account: { mode: "none" },
      party: { mode: "create_new", kind: "employee", confirmNewParty: true },
    });
    expect(touchOwnerStaffRes.status).toBe(403);
    expect((await touchOwnerStaffRes.json()).code).toBe("protected_owner_immutable");

    // 6C: Attempt to create account with Owner's username (case-insensitive) -> 403 protected_owner_immutable
    const collideOwnerUsernameRes = await postOnboardingAs(delegatedCreator.token, {
      mode: "commit",
      idempotencyKey: "onb-b2-touch-owner-username",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "منتحل اسم المالك", department: "management" },
      account: {
        mode: "create_new",
        username: "SYN.B2.OWNER",
        password: "ValidPassword#123",
        role: "reception",
      },
      party: { mode: "none" },
    });
    expect(collideOwnerUsernameRes.status).toBe(403);
    expect((await collideOwnerUsernameRes.json()).code).toBe("protected_owner_immutable");

    // Verify Owner row & control state are completely intact
    const {
      rows: [ownerControl],
    } = await pool.query<{ owner_user_id: number; state: string }>(
      "SELECT owner_user_id, state FROM staff_authority_control WHERE singleton",
    );
    expect(ownerControl).toEqual({ owner_user_id: ids.ownerUserId, state: "active" });
  });

  it("7) rolls back 100% atomically on mid-transaction failure leaving zero orphan users, subjects, events, parties, staff, or audit rows", async () => {
    const pool = db.getPool();
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");

    const snapshotCounts = async () =>
      (
        await pool.query<{
          users: number;
          subjects: number;
          events: number;
          current_bindings: number;
          registry_rev: string;
          parties: number;
          comm_history: number;
          hr_staff: number;
          hr_events: number;
          acc_links: number;
          party_links: number;
          runs: number;
          audits: number;
        }>(
          `SELECT (SELECT count(*)::int FROM users) AS users,
                  (SELECT count(*)::int FROM staff_identity_subjects) AS subjects,
                  (SELECT count(*)::int FROM staff_identity_binding_events) AS events,
                  (SELECT count(*)::int FROM staff_identity_current) AS current_bindings,
                  (SELECT registry_revision::text FROM staff_identity_state WHERE singleton) AS registry_rev,
                  (SELECT count(*)::int FROM parties) AS parties,
                  (SELECT count(*)::int FROM doctor_commission_history) AS comm_history,
                  (SELECT count(*)::int FROM hr_staff) AS hr_staff,
                  (SELECT count(*)::int FROM hr_identity_events) AS hr_events,
                  (SELECT count(*)::int FROM hr_staff_account_links) AS acc_links,
                  (SELECT count(*)::int FROM hr_staff_party_links) AS party_links,
                  (SELECT count(*)::int FROM hr_onboarding_runs) AS runs,
                  (SELECT count(*)::int FROM audit_log) AS audits`,
        )
      ).rows[0]!;

    const before = await snapshotCounts();

    const dummyActor: HrOnboardingActor = {
      userId: ids.ownerUserId,
      username: "syn.b2.owner",
      role: "admin",
      canCreateAccounts: true,
      canCreateAdminAccounts: true,
    };

    await expect(
      commitHrUnifiedOnboarding(
        pool,
        {
          personKind: "doctor",
          staff: {
            mode: "create_new",
            fullName: "د. فشل جزئي ذري",
            jobTitle: "طبيب اختبار التراجع",
            department: "doctors",
            contractKind: "commission",
          },
          account: {
            mode: "create_new",
            username: "dr.rollback.atomic",
            password: "AtomicRollbackPass#2026",
            role: "doctor",
          },
          party: {
            mode: "create_new",
            kind: "doctor",
            commissionPercent: 25,
            commissionBasis: "collected_cash",
            confirmNewParty: true,
          },
          schedule: {
            shiftStartTime: "10:00",
            shiftEndTime: "15:00",
            workingDays: [0, 1, 2],
            effectiveFrom: "2026-12-01",
          },
          reason: "اختبار تراجع كامل عند فشل جزئي قبل الإيصال النهائي",
        },
        dummyActor,
        {
          idempotencyKey: "onb-b2-atomic-rollback-001",
          confirmedPlan: true,
          canonicalSession: owner.handle,
          beforeFinalReceipt: async () => {
            throw new Error("SYNTHETIC_MID_TRANSACTION_FAILURE");
          },
        },
      ),
    ).rejects.toThrow("SYNTHETIC_MID_TRANSACTION_FAILURE");

    const after = await snapshotCounts();
    expect(after).toEqual(before);
  });

  it("8) handles two simultaneous clicks deterministically (idempotent replay on identical key, and 201 + 409 on concurrent conflicting username)", async () => {
    const pool = db.getPool();
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");

    // 8A: Two simultaneous clicks with the EXACT SAME idempotencyKey
    const doubleClickPayload = {
      mode: "commit",
      idempotencyKey: "onb-b2-double-click-same-key-001",
      confirmedPlan: true,
      personKind: "staff",
      staff: {
        mode: "create_new",
        fullName: "منى النقرة المزدوجة الاصطناعية",
        jobTitle: "مساعدة طبيب",
        department: "assistants",
        hireDate: "2026-12-01",
        contractKind: "salary",
        salaryAmountMinor: 180000,
        salaryCurrency: "YER",
        salaryPeriod: "monthly",
        salaryEffectiveOn: "2026-12-01",
      },
      account: {
        mode: "create_new",
        username: "mona.doubleclick.b2",
        password: "DoubleClickPass#2026",
        role: "assistant",
      },
      party: { mode: "none" },
      reason: "اختبار نقرتين متزامنتين بنفس المفتاح",
    };

    const [res1, res2] = await Promise.all([
      postOnboardingAs(owner.token, doubleClickPayload),
      postOnboardingAs(owner.token, doubleClickPayload),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 201]);

    const [b1, b2] = await Promise.all([res1.json(), res2.json()]);
    expect(b1.staffId).toBe(b2.staffId);
    expect(b1.userId).toBe(b2.userId);
    expect([b1.replayed, b2.replayed].sort()).toEqual([false, true]);

    const monaCount = Number(
      (await pool.query("SELECT count(*) FROM users WHERE username = 'mona.doubleclick.b2'")).rows[0]
        .count,
    );
    expect(monaCount).toBe(1);

    // 8B: Reusing the same idempotencyKey with a different payload -> 409 idempotency_key_payload_mismatch
    const mismatchRes = await postOnboardingAs(owner.token, {
      ...doubleClickPayload,
      account: { ...doubleClickPayload.account, username: "mona.different.b2" },
    });
    expect(mismatchRes.status).toBe(409);
    expect((await mismatchRes.json()).code).toBe("idempotency_key_payload_mismatch");

    // 8C: Two simultaneous clicks with DIFFERENT idempotencyKeys racing on the SAME username
    const makeRacePayload = (keySuffix: string, fullName: string) => ({
      mode: "commit",
      idempotencyKey: `onb-b2-race-username-${keySuffix}`,
      confirmedPlan: true,
      personKind: "staff",
      staff: {
        mode: "create_new",
        fullName,
        jobTitle: "استقبال",
        department: "secretariat",
      },
      account: {
        mode: "create_new",
        username: "race.conflict.b2",
        password: "RaceConflictPass#2026",
        role: "reception",
      },
      party: { mode: "none" },
    });

    const [raceA, raceB] = await Promise.all([
      postOnboardingAs(owner.token, makeRacePayload("A", "متسابق أول اصطناعي")),
      postOnboardingAs(owner.token, makeRacePayload("B", "متسابق ثانٍ اصطناعي")),
    ]);

    expect([raceA.status, raceB.status].sort()).toEqual([201, 409]);
    const loser = raceA.status === 409 ? await raceA.json() : await raceB.json();
    expect(loser.code).toBe("username_taken");

    const raceUsersCount = Number(
      (await pool.query("SELECT count(*) FROM users WHERE username = 'race.conflict.b2'")).rows[0]
        .count,
    );
    expect(raceUsersCount).toBe(1);
    const raceStaffCount = Number(
      (
        await pool.query(
          "SELECT count(*) FROM hr_staff WHERE full_name IN ('متسابق أول اصطناعي', 'متسابق ثانٍ اصطناعي')",
        )
      ).rows[0].count,
    );
    expect(raceStaffCount).toBe(1);
  });

  it("9) keeps 409 ready_account_create_requires_b2 enforced on old / unsupported routes and non-B2 calls", async () => {
    const pool = db.getPool();
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");

    // 9A: Direct POST /api/users with valid canonical Owner session STILL refuses with 409 ready_account_create_requires_b2
    const legacyUsersRouteRes = await postLegacyUsersAs(owner.token, {
      username: "old.route.blocked",
      displayName: "حساب من المسار القديم",
      role: "reception",
      password: "OldRouteBlockedPass#2026",
    });
    expect(legacyUsersRouteRes.status).toBe(409);
    expect((await legacyUsersRouteRes.json()).code).toBe("ready_account_create_requires_b2");

    // 9B: Legacy Studio session cookie hitting POST /api/hr/onboarding on canonical DB -> 409 ready_account_create_requires_b2
    const legacyStudioToken = createSessionToken({
      userId: ids.ownerUserId,
      username: "syn.b2.owner",
      role: "admin",
      expiresAt: Date.now() + 60_000,
    });
    const studioBypassRes = await postOnboardingAs(legacyStudioToken, {
      mode: "commit",
      idempotencyKey: "onb-b2-legacy-cookie-blocked",
      confirmedPlan: true,
      personKind: "staff",
      staff: { mode: "create_new", fullName: "محاولة كوكي قديم", department: "other" },
      account: {
        mode: "create_new",
        username: "legacy.cookie.blocked",
        password: "LegacyCookiePass#2026",
        role: "reception",
      },
      party: { mode: "none" },
    });
    expect(studioBypassRes.status).toBe(409);
    expect((await studioBypassRes.json()).code).toBe("ready_account_create_requires_b2");

    // 9C: Programmatic call to commitHrUnifiedOnboarding without canonicalSession on canonical DB -> 409
    await expect(
      commitHrUnifiedOnboarding(
        pool,
        {
          personKind: "staff",
          staff: { mode: "create_new", fullName: "محاولة بدون مقبض جلسة", department: "other" },
          account: {
            mode: "create_new",
            username: "no.handle.blocked",
            password: "NoHandlePass#2026",
            role: "reception",
          },
          party: { mode: "none" },
        },
        {
          userId: ids.ownerUserId,
          username: "syn.b2.owner",
          role: "admin",
          canCreateAccounts: true,
          canCreateAdminAccounts: true,
        },
        {
          idempotencyKey: "onb-b2-no-handle-blocked",
          confirmedPlan: true,
        },
      ),
    ).rejects.toMatchObject({
      code: "ready_account_create_requires_b2",
      status: 409,
    });

    // 9D: Unauthenticated request without any cookie still answers 401
    const unauthRes = await postOnboardingAs(undefined, {
      mode: "preview",
      personKind: "staff",
      staff: { mode: "create_new", fullName: "بلا جلسة", department: "other" },
      account: { mode: "none" },
    });
    expect(unauthRes.status).toBe(401);

    const blockedUsersCount = Number(
      (
        await pool.query(
          "SELECT count(*) FROM users WHERE username IN ('old.route.blocked', 'legacy.cookie.blocked', 'no.handle.blocked')",
        )
      ).rows[0].count,
    );
    expect(blockedUsersCount).toBe(0);
  });
  it("10) queued B2 commit cannot create duplicate or orphan records after the owner's prior revocation commits", async () => {
    const owner = await loginCanonical("syn.b2.owner", "SynOwnerPass#2026");
    const creator = await loginCanonical("syn.b2.hr.creator", "SynCreatorPass#2026");
    const pool = rawPool(isolatedUrl, 10);
    const holder = await pool.connect();
    let revoke: Promise<unknown> | undefined, queued: Promise<unknown> | undefined;
    const username = "b2.revoked.queued";
    const fullName = "اختبار اصطناعي لسحب التفويض أثناء التسجيل";
    const key = "onb-b2-revoke-before-admission";
    const fingerprint = async () => (await pool.query(
      "SELECT (SELECT count(*) FROM users WHERE username=$1)::int AS users, (SELECT count(*) FROM hr_staff WHERE full_name=$2)::int AS profiles, (SELECT count(*) FROM hr_onboarding_runs WHERE idempotency_key=$3)::int AS receipts",
      [username, fullName, key])).rows[0];
    try {
      const before = await fingerprint();
      const row = (await pool.query("SELECT permissions FROM users WHERE id=$1", [ids.delegatedCreatorId])).rows[0];
      const revision = JSON.parse(row.permissions).revision;
      await holder.query("BEGIN");
      const pid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["aqlan.canonical.identity.substrate.v1:public"]);
      revoke = updateStaffCapabilitiesIn(pool, "public", owner.handle, {
        targetUserId: ids.delegatedCreatorId, expectedRevision: revision,
        patientScope: "none", appointmentScope: "none",
        grants: { "staff.view": true, "hr.directory.view": true, "hr.staff.manage": true },
      }); void revoke.catch(() => {});
      await waitForBlockedBy(pool, pid, 10_000);
      queued = commitHrUnifiedOnboarding(pool, {
        personKind: "staff",
        staff: { mode: "create_new", fullName, department: "secretariat", contractKind: "unspecified" },
        account: { mode: "create_new", username, password: "RevokedSynthetic#2026", role: "reception" },
        party: { mode: "none" }, reason: "اختبار سحب التفويض قبل قفل التسجيل",
      }, {
        userId: ids.delegatedCreatorId, username: "syn.b2.hr.creator", role: "reception",
        canCreateAccounts: true, canCreateAdminAccounts: false,
      }, { canonicalSession: creator.handle, confirmedPlan: true, idempotencyKey: key });
      void queued.catch(() => {});
      const deadline = Date.now() + 10_000;
      while ((await waitForBlockedBy(pool, pid, 10_000)).length < 2) {
        if (Date.now() > deadline) throw new Error("B2 revocation race barrier missing");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      await holder.query("COMMIT");
      await revoke;
      await expect(queued).rejects.toThrow();
      expect(await fingerprint()).toEqual(before);
      const fresh = await loginCanonical("syn.b2.hr.creator", "SynCreatorPass#2026");
      const catalog = await getOnboardingAs(fresh.token);
      expect(catalog.status).toBe(200);
      expect(await catalog.json()).toMatchObject({ canCreateAccounts: false });
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
      await Promise.allSettled([revoke, queued].filter(Boolean));
      await pool.end();
    }
  });

  it("11) canonical future service termination blocks precisely at due time, never revives old sessions, protects owner and financial links", async () => {
    const pool=db.getPool();
    const owner=await loginCanonical("syn.b2.owner","SynOwnerPass#2026");
    const doctor=await loginCanonical("dr.tareq.b2","DrB2Ortho#Secret2026");
    const target=(await pool.query("SELECT h.id AS staff_id,u.id AS user_id,u.party_id,u.permissions,u.authorization_epoch::text epoch FROM hr_staff h JOIN users u ON u.id=h.user_id WHERE u.username='dr.tareq.b2'")).rows[0];
    const financial=async()=> (await pool.query("SELECT (SELECT count(*) FROM payables)::int AS payables,(SELECT count(*) FROM hr_payroll_items)::int AS payroll,(SELECT count(*) FROM hr_staff_party_links WHERE staff_id=$1 AND closed_at IS NULL)::int AS links,(SELECT party_id FROM users WHERE id=$2) AS party", [target.staff_id,target.user_id])).rows[0];
    const before=await financial();
    const action=(input:Parameters<typeof changeCanonicalStaffServiceLifecycleIn>[2])=>changeCanonicalStaffServiceLifecycleIn(pool,owner.handle,input);
    await expect(action({staffId:ids.ownerStaffId,action:"terminate",reason:"protected owner case",immediate:true})).rejects.toMatchObject({status:403,code:"owner_account_protected"});
    const effectiveAt=new Date(Date.now()+3000).toISOString();
    const scheduled=await action({staffId:target.staff_id,action:"terminate",reason:"future synthetic termination",effectiveAt});
    expect(scheduled.termination?.isEffectiveNow).toBe(false);
    expect(await admitCanonicalStaffSessionIn(pool,"public",doctor.handle)).not.toBeNull();
    const pending=(await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[target.user_id])).rows[0];
    expect(pending).toEqual({permissions:target.permissions,epoch:target.epoch});
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(effectiveAt)-Date.now()+150)));
    expect(await admitCanonicalStaffSessionIn(pool,"public",doctor.handle)).toBeNull();
    await action({staffId:target.staff_id,action:"reactivate",reason:"explicit synthetic reactivation"});
    expect(await admitCanonicalStaffSessionIn(pool,"public",doctor.handle)).toBeNull();
    const fresh=await loginCanonical("dr.tareq.b2","DrB2Ortho#Secret2026");
    expect(await admitCanonicalStaffSessionIn(pool,"public",fresh.handle)).not.toBeNull();
    expect(await financial()).toEqual(before);
    // Cancel a later scheduled termination before it is effective: fresh token
    // stays valid, revision/entitlements are not changed by cancellation.
    const beforeCancel=(await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[target.user_id])).rows[0];
    await action({staffId:target.staff_id,action:"terminate",reason:"cancelled future termination",effectiveAt:new Date(Date.now()+60_000).toISOString()});
    await action({staffId:target.staff_id,action:"reactivate",reason:"cancel before effective instant"});
    expect(await admitCanonicalStaffSessionIn(pool,"public",fresh.handle)).not.toBeNull();
    expect((await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[target.user_id])).rows[0]).toEqual(beforeCancel);
    expect(await financial()).toEqual(before);
    const after=(await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[target.user_id])).rows[0];
    expect(JSON.parse(after.permissions)).toEqual({...JSON.parse(target.permissions),revision:JSON.parse(target.permissions).revision+1});
    expect(BigInt(after.epoch)).toBe(BigInt(target.epoch)+1n);
  });
  it("12) canonical service lifecycle authority is proved after the exclusive fence; audit rollback is atomic", async () => {
    const pool=rawPool(isolatedUrl,10);
    const owner=await loginCanonical("syn.b2.owner","SynOwnerPass#2026");
    const target=(await pool.query("SELECT h.id AS staff_id,u.id AS user_id FROM hr_staff h JOIN users u ON u.id=h.user_id WHERE u.username='emp.nader.b2'")).rows[0];
    const creatorBefore=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
    const baseGrants={"hr.directory.view":true,"hr.staff.manage":true,"staff.view":true};
    await updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(creatorBefore.permissions).revision,patientScope:"none",appointmentScope:"none",grants:{...baseGrants,"staff.accounts.disable":true}});
    const delegated=await loginCanonical("syn.b2.hr.creator","SynCreatorPass#2026");
    const targetOld=await loginCanonical("emp.nader.b2","EmpB2Secret#Pass2026");
    await changeCanonicalStaffServiceLifecycleIn(pool,delegated.handle,{staffId:target.staff_id,action:"terminate",reason:"delegated positive case",immediate:true});
    expect(await admitCanonicalStaffSessionIn(pool,"public",targetOld.handle)).toBeNull();
    await changeCanonicalStaffServiceLifecycleIn(pool,delegated.handle,{staffId:target.staff_id,action:"reactivate",reason:"delegated positive reactivation"});
    expect(await admitCanonicalStaffSessionIn(pool,"public",targetOld.handle)).toBeNull();
    expect(await admitCanonicalStaffSessionIn(pool,"public",(await loginCanonical("emp.nader.b2","EmpB2Secret#Pass2026")).handle)).not.toBeNull();
    const snapshot=async()=> (await pool.query("SELECT h.work_status,h.end_date::text,u.permissions,u.authorization_epoch::text AS epoch,(SELECT count(*) FROM hr_service_terminations t WHERE staff_id=h.id)::int AS records,(SELECT count(*) FROM audit_log a WHERE entity_id=h.id::text AND action IN ('hr.staff.terminate','hr.staff.reactivate'))::int AS events FROM hr_staff h JOIN users u ON u.id=h.user_id WHERE h.id=$1",[target.staff_id])).rows[0];
    const before=await snapshot();
    const holder=await pool.connect();let revoke:Promise<unknown>|undefined,queued:Promise<unknown>|undefined;
    try{
      const current=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
      await holder.query("BEGIN");
      const pid=(await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["aqlan.canonical.identity.substrate.v1:public"]);
      revoke=updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(current.permissions).revision,patientScope:"none",appointmentScope:"none",grants:baseGrants});void revoke.catch(()=>{});
      await waitForBlockedBy(pool,pid,10000);
      queued=changeCanonicalStaffServiceLifecycleIn(pool,delegated.handle,{staffId:target.staff_id,action:"terminate",reason:"queued synthetic termination",immediate:true});void queued.catch(()=>{});
      const deadline=Date.now()+10000;
      while((await waitForBlockedBy(pool,pid,10000)).length<2){if(Date.now()>deadline)throw new Error("service lifecycle race barrier missing");await new Promise(resolve=>setTimeout(resolve,25));}
      await holder.query("COMMIT");await revoke;
      await expect(queued).rejects.toThrow(/^STAFF_OPERATION_/);
      expect(await snapshot()).toEqual(before);
      await pool.query("ALTER TABLE audit_log ADD CONSTRAINT lifecycle_audit_refusal CHECK(action<>'hr.staff.terminate') NOT VALID");
      try{
       await expect(changeCanonicalStaffServiceLifecycleIn(pool,owner.handle,{staffId:target.staff_id,action:"terminate",reason:"audit rejection witness",immediate:true})).rejects.toThrow();
       expect(await snapshot()).toEqual(before);
      }finally{await pool.query("ALTER TABLE audit_log DROP CONSTRAINT lifecycle_audit_refusal");}
    }finally{
      await holder.query("ROLLBACK").catch(()=>{});holder.release();
      await Promise.allSettled([revoke,queued].filter(Boolean));await pool.end();
    }
  });

  it("13) canonical identity reconcile links explicit target, rotates its session, and protects the owner", async () => {
    const pool=db.getPool();
    const owner=await loginCanonical("syn.b2.owner","SynOwnerPass#2026");
    const target=await loginCanonical("syn.b2.reception","SynReceptionPass#2026");
    
    const decision={
      key:reconcileDecisionKey(null),staffId:null,expectedRevision:null,fullName:"هوية اصطناعية من الحساب الصريح",userIds:[ids.receptionViewerId],partyId:null,
      confirmedSamePerson:true,reason:"ربط حساب اصطناعي بلا تخمين",sourceRef:"synthetic-account-explicit",closeAccountLinkIds:[],closePartyLinkId:null
    };
    const expected=buildPersonIdentityPlan(await readHrIdentitySources(pool),[decision]);
    const planRequest=(key:string)=>new Request("http://127.0.0.1:3000/api/hr/identity-reconcile",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mode:"plan",expectedSourceDigest:expected.sourceFingerprint,decisions:[{...decision,key}]})});
    const priorCookie=activeCookieToken;activeCookieToken=owner.token;
    let response:Response;
    try{
      // The snapshot wrapper currently redacts this malformed-domain error to 500;
      // the strict parser unit asserts its 400 domain refusal. No plan is returned.
      const malformed=await handleHrIdentityReconcilePost(planRequest("new:"+ids.receptionViewerId));
      expect(malformed.status).toBe(500);
      expect(await malformed.json()).not.toHaveProperty("plan");
      response=await handleHrIdentityReconcilePost(planRequest(decision.key));
    }finally{activeCookieToken=priorCookie;}
    expect(response.status).toBe(200);
    const plan=(await response.json()).plan;
    expect(plan).toEqual(expected);
    expect(plan.steps[0].action).not.toBe("conflict");
    const before=(await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[ids.receptionViewerId])).rows[0];
    const receipt=await applyCanonicalPersonIdentityPlanIn(pool,owner.handle,{requestId:"identity-explicit-account-001",plan});
    expect(receipt.people[0].staffId).toBeGreaterThan(0);
    expect((await pool.query("SELECT id FROM hr_staff_account_links WHERE staff_id=$1 AND user_id=$2 AND closed_at IS NULL",[receipt.people[0].staffId,ids.receptionViewerId])).rows).toHaveLength(1);
    const after=(await pool.query("SELECT permissions,authorization_epoch::text epoch FROM users WHERE id=$1",[ids.receptionViewerId])).rows[0];
    expect(JSON.parse(after.permissions)).toEqual({...JSON.parse(before.permissions),revision:JSON.parse(before.permissions).revision+1});
    expect(BigInt(after.epoch)).toBe(BigInt(before.epoch)+1n);
    expect(await admitCanonicalStaffSessionIn(pool,"public",target.handle)).toBeNull();
    expect(await admitCanonicalStaffSessionIn(pool,"public",(await loginCanonical("syn.b2.reception","SynReceptionPass#2026")).handle)).not.toBeNull();
    const replay=await applyCanonicalPersonIdentityPlanIn(pool,owner.handle,{requestId:"identity-explicit-account-001",plan});
    expect(replay).toEqual(receipt);
    const ownerPlan=buildPersonIdentityPlan(await readHrIdentitySources(pool),[{
      key:"owner-protected",staffId:null,expectedRevision:null,fullName:"هوية لا يجوز تكرارها",userIds:[ids.ownerUserId],partyId:null,confirmedSamePerson:true,
      reason:"محاولة اصطناعية محظورة",sourceRef:"synthetic-owner-protected",closeAccountLinkIds:[],closePartyLinkId:null
    }]);
    await expect(applyCanonicalPersonIdentityPlanIn(pool,owner.handle,{requestId:"identity-protected-owner-001",plan:ownerPlan})).rejects.toThrow();
    expect((await pool.query("SELECT id FROM hr_staff_account_links WHERE staff_id<>$1 AND user_id=$2 AND closed_at IS NULL",[ids.ownerStaffId,ids.ownerUserId])).rows).toHaveLength(0);
  });
  it("14) queued identity reconcile after authority revocation refuses and audit failure rolls back all records", async () => {
    const pool=rawPool(isolatedUrl,10);
    const owner=await loginCanonical("syn.b2.owner","SynOwnerPass#2026");
    const target=await loginCanonical("syn.b2.hr.noacc","SynHrOnlyPass#2026");
    const prior=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
    const base={"hr.directory.view":true,"hr.staff.manage":true,"staff.view":true};
    await updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(prior.permissions).revision,patientScope:"none",appointmentScope:"none",grants:{...base,"staff.profile.edit":true}});
    const actor=await loginCanonical("syn.b2.hr.creator","SynCreatorPass#2026");
    const fullName="هوية يجب أن لا تُنشأ عند سحب التفويض";
    const plan=buildPersonIdentityPlan(await readHrIdentitySources(pool),[{
      key:"blocked-identity",staffId:null,expectedRevision:null,fullName,userIds:[ids.hrNoAccountCreateId],partyId:null,
      confirmedSamePerson:true,reason:"شاهد اصطناعي لسحب التفويض",sourceRef:"synthetic-race",closeAccountLinkIds:[],closePartyLinkId:null
    }]);
    expect(plan.steps[0].action).not.toBe("conflict");
    const snapshot=async()=> (await pool.query("SELECT permissions,authorization_epoch::text epoch,(SELECT count(*) FROM hr_staff WHERE full_name=$2)::int AS profiles,(SELECT count(*) FROM hr_staff_account_links WHERE user_id=$1 AND closed_at IS NULL)::int AS links FROM users WHERE id=$1",[ids.hrNoAccountCreateId,fullName])).rows[0];
    const before=await snapshot(), holder=await pool.connect();let revoke:Promise<unknown>|undefined,queued:Promise<unknown>|undefined;
    try{
      const current=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
      await holder.query("BEGIN");
      const pid=(await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["aqlan.canonical.identity.substrate.v1:public"]);
      revoke=updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(current.permissions).revision,patientScope:"none",appointmentScope:"none",grants:base});void revoke.catch(()=>{});
      await waitForBlockedBy(pool,pid,10000);
      queued=applyCanonicalPersonIdentityPlanIn(pool,actor.handle,{requestId:"identity-race-001",plan});void queued.catch(()=>{});
      const deadline=Date.now()+10000;
      while((await waitForBlockedBy(pool,pid,10000)).length<2){if(Date.now()>deadline)throw new Error("identity revocation race barrier missing");await new Promise(resolve=>setTimeout(resolve,25));}
      await holder.query("COMMIT");await revoke;
      await expect(queued).rejects.toThrow(/^STAFF_OPERATION_/);
      expect(await snapshot()).toEqual(before);
      await pool.query("ALTER TABLE audit_log ADD CONSTRAINT identity_audit_refusal CHECK(action<>'hr.identity.reconcile') NOT VALID");
      try {
        const freshPlan=buildPersonIdentityPlan(await readHrIdentitySources(pool),plan.decisions);
        await expect(applyCanonicalPersonIdentityPlanIn(pool,owner.handle,{requestId:"identity-audit-rollback-001",plan:freshPlan})).rejects.toThrow();
        expect(await snapshot()).toEqual(before);
        expect(await admitCanonicalStaffSessionIn(pool,"public",target.handle)).not.toBeNull();
      } finally { await pool.query("ALTER TABLE audit_log DROP CONSTRAINT identity_audit_refusal"); }
    }finally{
      await holder.query("ROLLBACK").catch(()=>{});holder.release();
      await Promise.allSettled([revoke,queued].filter(Boolean));await pool.end();
    }
  });

  it("15) direct canonical HR linking serializes revocation, protects service terminations and invalidates changed identities", async () => {
    const pool=rawPool(isolatedUrl,10);
    const owner=await loginCanonical("syn.b2.owner","SynOwnerPass#2026");
    const target=await loginCanonical("syn.b2.hr.noacc","SynHrOnlyPass#2026");
    const profile=(await pool.query("INSERT INTO hr_staff(full_name,department,work_status,contract_kind,identity_revision,created_by) VALUES('ملف اصطناعي غير محول','secretariat','active','unspecified',0,'synthetic') RETURNING id")).rows[0].id;
    const prior=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
    const base={"hr.directory.view":true,"hr.staff.manage":true,"staff.view":true};
    await updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(prior.permissions).revision,patientScope:"none",appointmentScope:"none",grants:{...base,"staff.profile.edit":true}});
    const actor=await loginCanonical("syn.b2.hr.creator","SynCreatorPass#2026");
    const snapshot=async()=> (await pool.query("SELECT permissions,authorization_epoch::text epoch,(SELECT user_id FROM hr_staff WHERE id=$2) AS linked FROM users WHERE id=$1",[ids.hrNoAccountCreateId,profile])).rows[0];
    const before=await snapshot(),holder=await pool.connect();
    let revoke:Promise<unknown>|undefined,queued:Promise<unknown>|undefined;
    const cmd={staffId:profile,userId:ids.hrNoAccountCreateId,reason:"explicit synthetic link"};
    try{
      const current=(await pool.query("SELECT permissions FROM users WHERE id=$1",[ids.delegatedCreatorId])).rows[0];
      await holder.query("BEGIN");
      const pid=(await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["aqlan.canonical.identity.substrate.v1:public"]);
      revoke=updateStaffCapabilitiesIn(pool,"public",owner.handle,{targetUserId:ids.delegatedCreatorId,expectedRevision:JSON.parse(current.permissions).revision,patientScope:"none",appointmentScope:"none",grants:base});void revoke.catch(()=>{});
      await waitForBlockedBy(pool,pid,10000);
      queued=changeCanonicalHrAccountLinkIn(pool,actor.handle,cmd);void queued.catch(()=>{});
      const deadline=Date.now()+10000;
      while((await waitForBlockedBy(pool,pid,10000)).length<2){if(Date.now()>deadline)throw new Error("link revocation race barrier missing");await new Promise(resolve=>setTimeout(resolve,25));}
      await holder.query("COMMIT");await revoke;
      await expect(queued).rejects.toThrow(/^STAFF_OPERATION_/);expect(await snapshot()).toEqual(before);
      await expect(changeCanonicalHrAccountLinkIn(pool,owner.handle,{...cmd,userId:ids.ownerUserId})).rejects.toMatchObject({status:403});
      await pool.query("ALTER TABLE audit_log ADD CONSTRAINT link_audit_refusal CHECK(action<>'hr.staff.link_user') NOT VALID");
      try{await expect(changeCanonicalHrAccountLinkIn(pool,owner.handle,cmd)).rejects.toThrow();expect(await snapshot()).toEqual(before);}
      finally{await pool.query("ALTER TABLE audit_log DROP CONSTRAINT link_audit_refusal");}
      await changeCanonicalHrAccountLinkIn(pool,owner.handle,cmd);
      expect((await snapshot()).linked).toBe(ids.hrNoAccountCreateId);
      expect(await admitCanonicalStaffSessionIn(pool,"public",target.handle)).toBeNull();
      const fresh=await loginCanonical("syn.b2.hr.noacc","SynHrOnlyPass#2026");
      const currentLinked=await snapshot();
      await changeCanonicalStaffServiceLifecycleIn(pool,owner.handle,{staffId:profile,action:"terminate",reason:"future service lock",effectiveAt:new Date(Date.now()+60000).toISOString()});
      await expect(changeCanonicalHrAccountLinkIn(pool,owner.handle,{...cmd,userId:null})).rejects.toMatchObject({status:409});
      expect(await snapshot()).toEqual(currentLinked);
      await changeCanonicalStaffServiceLifecycleIn(pool,owner.handle,{staffId:profile,action:"reactivate",reason:"cancel synthetic future service"});
      await changeCanonicalHrAccountLinkIn(pool,owner.handle,{...cmd,userId:null});
      expect((await snapshot()).linked).toBeNull();
      expect(await admitCanonicalStaffSessionIn(pool,"public",fresh.handle)).toBeNull();
      expect(await admitCanonicalStaffSessionIn(pool,"public",(await loginCanonical("syn.b2.hr.noacc","SynHrOnlyPass#2026")).handle)).not.toBeNull();
    }finally{await holder.query("ROLLBACK").catch(()=>{});holder.release();await Promise.allSettled([revoke,queued].filter(Boolean));await pool.end();}
  });

});
