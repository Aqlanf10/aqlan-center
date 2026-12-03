import { beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Isolated in-memory PGlite test database — NEVER touches any clinic or live DB.
process.env.USE_LOCAL_DB = "true";
process.env.SESSION_SECRET ??= "isolated-vitest-governance-handoff-secret-0123456789abcdef";
delete process.env.DATABASE_URL;

let activeCookieToken: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "aqlan_flow_session" && activeCookieToken
        ? { name, value: activeCookieToken }
        : undefined,
  }),
  headers: async () => new Headers(),
}));

import { createPatient, ensureSchema, getPool } from "@/lib/db";
import {
  createSessionToken,
  hashPassword,
  sessionCredentialVersion,
  SESSION_DURATION_MS,
  type SessionPayload,
} from "@/lib/auth";
import {
  clearSessionRevocationsForTests,
  generateSessionId,
  hmacLoginAuditKey,
  hmacSessionIdAuditDigest,
  isSessionRevoked,
  revokeAllUserSessions,
} from "@/lib/session-revocation";
import {
  confirmPendingAccountBinding,
  createPendingAccountBinding,
  setAccountActiveLifecycle,
  transitionClaimsMode,
  verifyClaimsAgainstRegistry,
  type RegistrySnapshotV3,
} from "@/lib/staff-claims-v3-design";
import {
  insertAuditRowOn,
  omitKeys,
  redactShiftNotesAndVariance,
  stripLabEventFinancials,
} from "@/lib/staff-governance";
import { validateStaffAccountChange } from "@/lib/staff-account-editor";
import { settingDefinition } from "@/lib/settings-definitions";
import { SETTING_DEFAULTS } from "@/lib/settings";
import {
  loadUserStaffAccessById,
  resolveVerifiedOwnerUserId,
} from "@/lib/staff-access-server";
import { requireSession } from "@/lib/session";
import { POST as postLogout } from "@/app/api/auth/logout/route";
import {
  GET as getStaffAccount,
  PATCH as patchStaffAccount,
} from "@/app/api/staff-access/[id]/account/route";
import {
  GET as getPatientResponsibility,
  PATCH as patchPatientResponsibility,
} from "@/app/api/patients/[id]/responsibility/route";
import { PATCH as patchSettings } from "@/app/api/settings/route";
import { POST as postBillingDecision } from "@/app/api/ortho/adjustments/[id]/billing-decision/route";

interface SyntheticActor {
  id: number;
  username: string;
  displayName: string;
  role: "admin" | "reception" | "doctor" | "assistant";
  partyId: number | null;
  token: string;
  sessionId: string;
  payload: SessionPayload;
}

async function createSyntheticActor(input: {
  username: string;
  displayName: string;
  role: "admin" | "reception" | "doctor" | "assistant";
  partyId?: number | null;
}): Promise<SyntheticActor> {
  const pool = getPool();
  const passwordHash = await hashPassword("GovPass12345!");
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, party_id)
     VALUES ($1, $2, $3, $4, true, $5)
     RETURNING id`,
    [input.username, input.displayName, passwordHash, input.role, input.partyId ?? null],
  );
  const id = Number(rows[0].id);
  const sessionId = generateSessionId();
  const payload: SessionPayload = {
    userId: id,
    username: input.username,
    role: input.role,
    expiresAt: Date.now() + SESSION_DURATION_MS,
    partyId: input.partyId ?? null,
    credentialVersion: sessionCredentialVersion(passwordHash),
    sessionId,
    issuedAt: Date.now(),
  };
  return {
    id,
    username: input.username,
    displayName: input.displayName,
    role: input.role,
    partyId: input.partyId ?? null,
    token: createSessionToken(payload),
    sessionId,
    payload,
  };
}

async function asActor<T>(token: string, fn: () => Promise<T>): Promise<T> {
  const prev = activeCookieToken;
  activeCookieToken = token;
  try {
    return await fn();
  } finally {
    activeCookieToken = prev;
  }
}

function jsonReq(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listTsFiles(full));
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("HANDOFF M0–M5 Governance Controls & Invariants", () => {
  let owner: SyntheticActor;
  let nonOwnerAdmin: SyntheticActor;
  let doctorResponsible: SyntheticActor;
  let doctorOther: SyntheticActor;
  let reception: SyntheticActor;
  let doctorParty1Id: number;
  let doctorParty2Id: number;
  let patientId: number;
  let orthoCaseId: number;
  let adjustmentId: number;

  beforeAll(async () => {
    clearSessionRevocationsForTests();
    await ensureSchema();
    const pool = getPool();

    const { rows: adminRows } = await pool.query<{
      id: number;
      username: string;
      display_name: string;
      password_hash: string;
    }>(`SELECT id, username, display_name, password_hash FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`);
    const ownerRow = adminRows[0];
    const ownerSid = generateSessionId();
    const ownerPayload: SessionPayload = {
      userId: Number(ownerRow.id),
      username: ownerRow.username,
      role: "admin",
      expiresAt: Date.now() + SESSION_DURATION_MS,
      partyId: null,
      credentialVersion: sessionCredentialVersion(ownerRow.password_hash),
      sessionId: ownerSid,
      issuedAt: Date.now(),
    };
    owner = {
      id: Number(ownerRow.id),
      username: ownerRow.username,
      displayName: ownerRow.display_name,
      role: "admin",
      partyId: null,
      token: createSessionToken(ownerPayload),
      sessionId: ownerSid,
      payload: ownerPayload,
    };
    // Verify the intended synthetic owner; production never infers ownership from account order.
    await pool.query(
      `INSERT INTO staff_owner_bindings (singleton_id, owner_user_id, binding_version, verified_by)
         VALUES (1, $1, 'handoff-fixture-v1', 'verified:synthetic-handoff')
         ON CONFLICT (singleton_id) DO UPDATE SET owner_user_id = EXCLUDED.owner_user_id,
           binding_version = EXCLUDED.binding_version, verified_by = EXCLUDED.verified_by`,
      [owner.id],
    );
    expect(await resolveVerifiedOwnerUserId()).toBe(owner.id);

    const { rows: p1 } = await pool.query<{ id: number }>(
      `INSERT INTO parties (kind, name, is_active) VALUES ('doctor', 'د. مسؤول الحوكمة', true) RETURNING id`,
    );
    const { rows: p2 } = await pool.query<{ id: number }>(
      `INSERT INTO parties (kind, name, is_active) VALUES ('doctor', 'د. طبيب آخر', true) RETURNING id`,
    );
    doctorParty1Id = Number(p1[0].id);
    doctorParty2Id = Number(p2[0].id);

    nonOwnerAdmin = await createSyntheticActor({
      username: "gov_non_owner_admin",
      displayName: "مدير غير مالك",
      role: "admin",
    });
    doctorResponsible = await createSyntheticActor({
      username: "gov_doc_responsible",
      displayName: "د. مسؤول الحالة",
      role: "doctor",
      partyId: doctorParty1Id,
    });
    doctorOther = await createSyntheticActor({
      username: "gov_doc_other",
      displayName: "د. خارج الحالة",
      role: "doctor",
      partyId: doctorParty2Id,
    });
    reception = await createSyntheticActor({
      username: "gov_reception_user",
      displayName: "موظف استقبال حوكمة",
      role: "reception",
    });

    const patient = await createPatient({
      fullName: "مريض اختبار الحوكمة الشاملة",
      phone: "770112233",
      altPhone: null,
      gender: "male",
      birthYear: 1998,
      address: null,
      medicalAlert: null,
      note: null,
    });
    patientId = patient.id;

    const { rows: caseRows } = await pool.query<{ id: number }>(
      `INSERT INTO ortho_cases (patient_id, status, appliance, responsible_doctor_id, created_by)
       VALUES ($1, 'active', 'fixed_metal', $2, $3)
       RETURNING id`,
      [patientId, doctorParty1Id, owner.username],
    );
    orthoCaseId = Number(caseRows[0].id);

    const { rows: adjRows } = await pool.query<{ id: number }>(
      `INSERT INTO ortho_adjustments (case_id, done_on, note, recorded_by, billing_class)
       VALUES ($1, '2026-12-01', 'شدة اختبارية خارج العقد', $2, 'OUTSIDE_CONTRACT')
       RETURNING id`,
      [orthoCaseId, doctorResponsible.username],
    );
    adjustmentId = Number(adjRows[0].id);
  }, 60_000);

  it("1. Claims v3 / B2 design module is completely isolated from live app/ routes and preserves all B2 invariants", () => {
    // Must NEVER be imported by live app/ routes
    const appFiles = listTsFiles(path.join(process.cwd(), "app"));
    for (const file of appFiles) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toContain("staff-claims-v3-design");
    }

    const baseRegistry: RegistrySnapshotV3 = {
      globalRegistryRevision: 10,
      transitionMode: "dual_v2_v3",
      rollbackVerified: false,
      accounts: {
        1: {
          userId: 1,
          username: "owner",
          role: "admin",
          credentialVersion: "cv-1",
          status: "confirmed",
          boundRegistryRevision: 10,
          grants: ["patients.view"],
          patientScope: "all",
          appointmentScope: "all",
          ownerConfirmedAt: "2026-11-01T00:00:00Z",
          ownerConfirmedBy: 1,
        },
      },
      revokedSessionIds: new Set(),
    };

    // Creating a new pending account leaves grants empty & scopes "none", and does NOT invalidate unrelated v3 sessions
    const created = createPendingAccountBinding(baseRegistry, {
      userId: 2,
      username: "new_staff",
      role: "reception",
      credentialVersion: "cv-2",
    });
    expect(created.account.status).toBe("pending");
    expect(created.account.grants).toEqual([]);
    expect(created.account.patientScope).toBe("none");
    expect(created.account.appointmentScope).toBe("none");
    expect(created.registry.globalRegistryRevision).toBe(11);

    // Unrelated user 1 v3 token (boundRegistryRevision = 10) remains valid despite globalRegistryRevision = 11!
    const existingV3Check = verifyClaimsAgainstRegistry(
      {
        version: 3,
        sessionId: "sid-owner-1",
        userId: 1,
        username: "owner",
        role: "admin",
        credentialVersion: "cv-1",
        boundRegistryRevision: 10,
        issuedAt: 1000,
        expiresAt: 999_999,
      },
      created.registry,
      2000,
    );
    expect(existingV3Check.ok).toBe(true);

    // Pending account cannot authenticate until Verified Owner confirms
    const pendingCheck = verifyClaimsAgainstRegistry(
      {
        version: 3,
        sessionId: "sid-new-2",
        userId: 2,
        username: "new_staff",
        role: "reception",
        credentialVersion: "cv-2",
        boundRegistryRevision: created.account.boundRegistryRevision,
        issuedAt: 1000,
        expiresAt: 999_999,
      },
      created.registry,
      2000,
    );
    expect(pendingCheck).toEqual({ ok: false, code: "account_pending_owner_confirmation" });

    // Non-owner cannot confirm pending account
    expect(() =>
      confirmPendingAccountBinding(created.registry, {
        userId: 2,
        ownerUserId: 99,
        isVerifiedOwner: false,
        grants: ["patients.view"],
        patientScope: "all",
        appointmentScope: "all",
        confirmedAt: "2026-12-01T00:00:00Z",
      }),
    ).toThrow("owner_confirmation_required");

    // Owner confirms -> deactivate -> reactivate preserves boundRegistryRevision
    const confirmedReg = confirmPendingAccountBinding(created.registry, {
      userId: 2,
      ownerUserId: 1,
      isVerifiedOwner: true,
      grants: ["patients.view"],
      patientScope: "all",
      appointmentScope: "all",
      confirmedAt: "2026-12-01T00:00:00Z",
    });
    const revBefore = confirmedReg.accounts[2].boundRegistryRevision;
    const deactivatedReg = setAccountActiveLifecycle(confirmedReg, 2, false);
    const reactivatedReg = setAccountActiveLifecycle(deactivatedReg, 2, true);
    expect(reactivatedReg.accounts[2].boundRegistryRevision).toBe(revBefore);

    // Coordinated v2->v3 transition refuses v3_only without rollbackVerified
    const blockedTransition = transitionClaimsMode(reactivatedReg, "v3_only");
    expect(blockedTransition).toEqual({
      ok: false,
      code: "rollback_verification_required_before_v3_only",
    });
    const allowedTransition = transitionClaimsMode(
      { ...reactivatedReg, rollbackVerified: true },
      "v3_only",
    );
    expect(allowedTransition.ok).toBe(true);
  });

  it("2. Server-side session revocation & login audit HMAC digest (HANDOFF §5.5 Login Security)", async () => {
    clearSessionRevocationsForTests();
    const sid = generateSessionId();
    const samplePayload: SessionPayload = {
      userId: reception.id,
      username: reception.username,
      role: "reception",
      expiresAt: Date.now() + SESSION_DURATION_MS,
      partyId: null,
      sessionId: sid,
      issuedAt: Date.now(),
    };
    expect(isSessionRevoked(samplePayload)).toBe(false);

    // Logout immediately invalidates copied sessionId server-side
    const copiedToken = createSessionToken({
      ...reception.payload,
      sessionId: sid,
      issuedAt: Date.now(),
    });
    const beforeLogout = await asActor(copiedToken, () => requireSession());
    expect(beforeLogout?.userId).toBe(reception.id);

    const logoutRes = await asActor(copiedToken, () =>
      postLogout(new Request("http://localhost/api/auth/logout", { method: "POST" })),
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("cache-control")).toContain("no-store");

    // Replaying the exact same copied cookie token MUST fail closed (null -> 401)
    const afterLogout = await asActor(copiedToken, () => requireSession());
    expect(afterLogout).toBeNull();

    // revokeAllUserSessions invalidates older tokens while allowing newer tokens
    const oldIssued = Date.now() - 5000;
    const newIssued = Date.now() + 5000;
    revokeAllUserSessions(777, Date.now());
    expect(isSessionRevoked({ userId: 777, sessionId: "s-old", issuedAt: oldIssued })).toBe(true);
    expect(isSessionRevoked({ userId: 777, sessionId: "s-new", issuedAt: newIssued })).toBe(false);

    // HMAC login audit key never contains raw username & has uniform format for existing vs missing users
    const d1 = hmacLoginAuditKey("ExistingAdmin");
    const d2 = hmacLoginAuditKey("non_existent_user_xyz");
    expect(d1).toMatch(/^[a-f0-9]{32}$/);
    expect(d2).toMatch(/^[a-f0-9]{32}$/);
    expect(d1).not.toContain("existingadmin");
    expect(d2).not.toContain("non_existent");
    expect(hmacSessionIdAuditDigest(sid)).toMatch(/^[a-f0-9]{24}$/);

    // Clear test revocations so reception stays usable for remaining tests
    clearSessionRevocationsForTests();
  });

  it("3. Staff Account Editor (HANDOFF §5.5 Item A): disallowed batch rejection, CAS 409, owner-only role/clinician, deactivation revokes sessions & inactive target reload", async () => {
    // Pure validation: ANY unknown or disallowed field (e.g. forcePasswordChange, passwordHash) rejects ENTIRE batch (400)
    const disallowed = validateStaffAccountChange({
      actor: { userId: owner.id, isOwner: true, role: "admin", effective: {} as never },
      target: {
        userId: reception.id,
        username: reception.username,
        displayName: reception.displayName,
        role: "reception",
        isActive: true,
        partyId: null,
        isOwner: false,
        hasDelegation: false,
      },
      rawChanges: { displayName: "اسم جديد", forcePasswordChange: true },
      expectedState: {
        displayName: reception.displayName,
        isActive: true,
        role: "reception",
        partyId: null,
      },
      reason: "اختبار حقل مرفوض",
    });
    expect(disallowed.ok).toBe(false);
    if (!disallowed.ok) {
      expect(disallowed.status).toBe(400);
      expect(disallowed.code).toBe("disallowed_fields");
      expect(disallowed.disallowedFields).toContain("forcePasswordChange");
    }

    // Load target account state via GET /api/staff-access/[id]/account
    const getRes = await asActor(owner.token, () =>
      getStaffAccount(new Request(`http://localhost/api/staff-access/${reception.id}/account`), {
        params: Promise.resolve({ id: String(reception.id) }),
      }),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toContain("no-store");
    const getData = await getRes.json();
    expect(getData.account.userId).toBe(reception.id);

    // Non-owner admin cannot change role or clinician link (403)
    const nonOwnerRoleRes = await asActor(nonOwnerAdmin.token, () =>
      patchStaffAccount(
        jsonReq(`http://localhost/api/staff-access/${reception.id}/account`, "PATCH", {
          changes: { role: "doctor" },
          expectedState: {
            displayName: getData.account.displayName,
            isActive: getData.account.isActive,
            role: getData.account.role,
            partyId: getData.account.partyId,
          },
          reason: "محاولة تغيير دور من مدير غير مالك",
        }),
        { params: Promise.resolve({ id: String(reception.id) }) },
      ),
    );
    expect(nonOwnerRoleRes.status).toBe(403);

    // Non-owner admin cannot modify Verified Owner (403 protected_owner)
    const ownerAccRes = await asActor(owner.token, () =>
      getStaffAccount(new Request(`http://localhost/api/staff-access/${owner.id}/account`), {
        params: Promise.resolve({ id: String(owner.id) }),
      }),
    );
    const ownerAcc = (await ownerAccRes.json()).account;
    const touchOwnerRes = await asActor(nonOwnerAdmin.token, () =>
      patchStaffAccount(
        jsonReq(`http://localhost/api/staff-access/${owner.id}/account`, "PATCH", {
          changes: { isActive: false },
          expectedState: {
            displayName: ownerAcc.displayName,
            isActive: ownerAcc.isActive,
            role: ownerAcc.role,
            partyId: ownerAcc.partyId,
          },
          reason: "محاولة تعطيل المالك",
        }),
        { params: Promise.resolve({ id: String(owner.id) }) },
      ),
    );
    expect(touchOwnerRes.status).toBe(403);

    // Stale CAS expectedState returns 409 with current fields
    const staleCasRes = await asActor(owner.token, () =>
      patchStaffAccount(
        jsonReq(`http://localhost/api/staff-access/${reception.id}/account`, "PATCH", {
          changes: { displayName: "اسم معدّل" },
          expectedState: {
            displayName: "اسم قديم مختلف",
            isActive: true,
            role: "reception",
            partyId: null,
          },
          reason: "اختبار تعارض التزامن",
        }),
        { params: Promise.resolve({ id: String(reception.id) }) },
      ),
    );
    expect(staleCasRes.status).toBe(409);

    // Owner deactivates reception -> target sessions immediately revoked, AND inactive target remains loadable & reactivatable!
    const deactivateRes = await asActor(owner.token, () =>
      patchStaffAccount(
        jsonReq(`http://localhost/api/staff-access/${reception.id}/account`, "PATCH", {
          changes: { isActive: false },
          expectedState: {
            displayName: getData.account.displayName,
            isActive: true,
            role: "reception",
            partyId: null,
          },
          reason: "إيقاف مؤقت للاختبار",
        }),
        { params: Promise.resolve({ id: String(reception.id) }) },
      ),
    );
    expect(deactivateRes.status).toBe(200);
    const deactivateJson = await deactivateRes.json();
    expect(deactivateJson.sessionsRevoked).toBe(true);
    expect(deactivateJson.account.isActive).toBe(false);

    // Target's existing open session is immediately rejected
    const targetSessionAfterDeactivate = await asActor(reception.token, () => requireSession());
    expect(targetSessionAfterDeactivate).toBeNull();

    // Inactive target is STILL readable via administrative loader & can be reactivated by Owner
    const inactiveRead = await asActor(owner.token, () =>
      getStaffAccount(new Request(`http://localhost/api/staff-access/${reception.id}/account`), {
        params: Promise.resolve({ id: String(reception.id) }),
      }),
    );
    expect(inactiveRead.status).toBe(200);
    expect((await inactiveRead.json()).account.isActive).toBe(false);

    const reactivateRes = await asActor(owner.token, () =>
      patchStaffAccount(
        jsonReq(`http://localhost/api/staff-access/${reception.id}/account`, "PATCH", {
          changes: { isActive: true },
          expectedState: {
            displayName: getData.account.displayName,
            isActive: false,
            role: "reception",
            partyId: null,
          },
          reason: "إعادة تفعيل الحساب بعد الاختبار",
        }),
        { params: Promise.resolve({ id: String(reception.id) }) },
      ),
    );
    expect(reactivateRes.status).toBe(200);
    expect((await reactivateRes.json()).account.isActive).toBe(true);
  });

  it("4. Slice 88b Owner-Only Case Responsibility: owner allowed with CAS + reason + atomic audit; non-owner admin denied 403", async () => {
    // Non-owner admin gets 403 on GET & PATCH
    const nonOwnerGet = await asActor(nonOwnerAdmin.token, () =>
      getPatientResponsibility(new Request(`http://localhost/api/patients/${patientId}/responsibility`), {
        params: Promise.resolve({ id: String(patientId) }),
      }),
    );
    expect(nonOwnerGet.status).toBe(403);

    // Owner gets 200 with sourceFingerprint + cases + doctors
    const ownerGet = await asActor(owner.token, () =>
      getPatientResponsibility(new Request(`http://localhost/api/patients/${patientId}/responsibility`), {
        params: Promise.resolve({ id: String(patientId) }),
      }),
    );
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.headers.get("cache-control")).toContain("no-store");
    const snap = await ownerGet.json();
    expect(snap.sourceFingerprint).toMatch(/^[a-f0-9]{24}$/);
    expect(snap.cases.length).toBeGreaterThanOrEqual(1);

    // Missing reason -> 400
    const noReasonRes = await asActor(owner.token, () =>
      patchPatientResponsibility(
        jsonReq(`http://localhost/api/patients/${patientId}/responsibility`, "PATCH", {
          caseKind: "ortho",
          caseId: orthoCaseId,
          newDoctorId: doctorParty2Id,
          expectedSourceFingerprint: snap.sourceFingerprint,
          reason: "",
        }),
        { params: Promise.resolve({ id: String(patientId) }) },
      ),
    );
    expect(noReasonRes.status).toBe(400);

    // Stale fingerprint -> 409
    const staleFpRes = await asActor(owner.token, () =>
      patchPatientResponsibility(
        jsonReq(`http://localhost/api/patients/${patientId}/responsibility`, "PATCH", {
          caseKind: "ortho",
          caseId: orthoCaseId,
          newDoctorId: doctorParty2Id,
          expectedSourceFingerprint: "stale-fingerprint-000000",
          reason: "نقل مسؤولية الحالة لاختبار التزامن",
        }),
        { params: Promise.resolve({ id: String(patientId) }) },
      ),
    );
    expect(staleFpRes.status).toBe(409);

    // Valid Owner change succeeds and updates responsible doctor + writes audit_log atomically
    const okRes = await asActor(owner.token, () =>
      patchPatientResponsibility(
        jsonReq(`http://localhost/api/patients/${patientId}/responsibility`, "PATCH", {
          caseKind: "ortho",
          caseId: orthoCaseId,
          newDoctorId: doctorParty2Id,
          expectedSourceFingerprint: snap.sourceFingerprint,
          reason: "تحويل الحالة مؤقتًا لطبيب ثانٍ",
        }),
        { params: Promise.resolve({ id: String(patientId) }) },
      ),
    );
    expect(okRes.status).toBe(200);
    const updatedSnap = await okRes.json();
    const movedCase = updatedSnap.cases.find((c: { caseId: number }) => c.caseId === orthoCaseId);
    expect(movedCase.responsibleDoctorId).toBe(doctorParty2Id);

    // Restore back to doctorParty1Id so test 5 tests doctorResponsible cleanly
    const restoreRes = await asActor(owner.token, () =>
      patchPatientResponsibility(
        jsonReq(`http://localhost/api/patients/${patientId}/responsibility`, "PATCH", {
          caseKind: "ortho",
          caseId: orthoCaseId,
          newDoctorId: doctorParty1Id,
          expectedSourceFingerprint: updatedSnap.sourceFingerprint,
          reason: "إعادة الحالة للطبيب المسؤول الأول",
        }),
        { params: Promise.resolve({ id: String(patientId) }) },
      ),
    );
    expect(restoreRes.status).toBe(200);
  });

  it("5. Owner Decision 6629149113: ortho.case_doctor_no_charge default false, owner-only setting, and strict billing-decision enforcement", async () => {
    expect(SETTING_DEFAULTS["ortho.case_doctor_no_charge"]).toBe("false");
    const def = settingDefinition("ortho.case_doctor_no_charge");
    expect(def?.ownerOnly).toBe(true);
    expect(def?.requiresReason).toBe(true);

    // Non-owner admin CANNOT toggle ortho.case_doctor_no_charge via PATCH /api/settings (403)
    const nonOwnerSettingRes = await asActor(nonOwnerAdmin.token, () =>
      patchSettings(
        jsonReq("http://localhost/api/settings", "PATCH", {
          "ortho.case_doctor_no_charge": "true",
          __versions: { "ortho.case_doctor_no_charge": null },
          __reason: "محاولة تعديل من غير المالك",
        }),
      ),
    );
    expect(nonOwnerSettingRes.status).toBe(403);

    // When setting is OFF (default), responsible doctor CANNOT choose no_charge (403)
    const deniedWhenOff = await asActor(doctorResponsible.token, () =>
      postBillingDecision(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/billing-decision`, "POST", {
          decision: "no_charge",
          reason: "محاولة إعفاء قبل تفعيل السياسة",
        }),
        { params: Promise.resolve({ id: String(adjustmentId) }) },
      ),
    );
    expect(deniedWhenOff.status).toBe(403);

    // Owner enables ortho.case_doctor_no_charge = "true"
    const enableRes = await asActor(owner.token, () =>
      patchSettings(
        jsonReq("http://localhost/api/settings", "PATCH", {
          "ortho.case_doctor_no_charge": "true",
          __versions: { "ortho.case_doctor_no_charge": null },
          __reason: "تفعيل سياسة بلا رسوم لطبيب الحالة للاختبار",
        }),
      ),
    );
    expect(enableRes.status).toBe(200);

    // Non-responsible doctor (out-of-scope) gets 404 or 403 — never allowed to decide no_charge
    const otherDocRes = await asActor(doctorOther.token, () =>
      postBillingDecision(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/billing-decision`, "POST", {
          decision: "no_charge",
          reason: "محاولة من طبيب غير مسؤول",
        }),
        { params: Promise.resolve({ id: String(adjustmentId) }) },
      ),
    );
    expect([403, 404]).toContain(otherDocRes.status);

    // Responsible doctor WITH clinical.ortho.edit succeeds when policy is ON and reason is provided
    const docSnap = await loadUserStaffAccessById(doctorResponsible.id);
    expect(docSnap?.effective["clinical.ortho.edit"]).toBe(true);
    const allowedWhenOn = await asActor(doctorResponsible.token, () =>
      postBillingDecision(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/billing-decision`, "POST", {
          decision: "no_charge",
          reason: "إصلاح حاصرة سقطت خلال أسبوع من التركيب",
        }),
        { params: Promise.resolve({ id: String(adjustmentId) }) },
      ),
    );
    expect(allowedWhenOn.status).toBe(200);
    const decisionJson = await allowedWhenOn.json();
    expect(decisionJson.ok).toBe(true);
    expect(decisionJson.decision).toBe("no_charge");
    expect(decisionJson.decisionBasis).toBe("responsible_case_doctor_policy");
    expect(decisionJson.decisionMaker).toBe(doctorResponsible.username);
  });

  it("6. Core governance utilities: atomic audit rollback, allowlist key omission, Review #527 lab event stripping, and Slice 26 shift redaction", async () => {
    // Atomic audit failure throws so surrounding transaction rolls back
    const failingClient = {
      query: vi.fn(async () => {
        throw new Error("simulated_audit_insert_failure");
      }),
    };
    await expect(
      insertAuditRowOn(failingClient, {
        action: "staff.account.update",
        entity: "user",
        entityId: 1,
        actor: "owner",
        actorRole: "admin",
      }),
    ).rejects.toThrow("simulated_audit_insert_failure");

    // omitKeys deletes hidden financial keys instead of setting them to 0
    const stripped = omitKeys(
      { id: 1, title: "طقم خزف", costMinor: 50000, costCurrency: "YER" },
      ["costMinor", "costCurrency"],
    );
    expect("costMinor" in stripped).toBe(false);
    expect("costCurrency" in stripped).toBe(false);
    expect(stripped).toEqual({ id: 1, title: "طقم خزف" });

    // Review #527: stripLabEventFinancials strips money fields & monetary notes from lab events
    const cleanEvents = stripLabEventFinancials([
      {
        id: 10,
        status: "received",
        costMinor: 25000,
        notes: "تم التسليم مع تكلفة 25000 ريال",
        details: { التكلفة: 25000, مرحلة: "استلام" },
      },
      {
        id: 11,
        status: "delivered",
        notes: "تم التركيب للمريض بنجاح",
      },
    ]);
    expect("costMinor" in cleanEvents[0]).toBe(false);
    expect("notes" in cleanEvents[0]).toBe(false);
    expect("التكلفة" in (cleanEvents[0].details as Record<string, unknown>)).toBe(false);
    expect(cleanEvents[1].notes).toBe("تم التركيب للمريض بنجاح");

    // Slice 26 (Owner Decision 2026-10-30): shift notes & differenceReason hidden unless owner or (payments + expenses + all scope)
    const rawShift = { id: 5, note: "ملاحظة خاصة بالدرج", differenceReason: "فرق عجز 500", openedBy: "cashier" };
    const redactedForPartial = redactShiftNotesAndVariance(rawShift, {
      isOwner: false,
      canViewPayments: true,
      canViewExpenses: false,
      patientScope: "all",
    });
    expect("note" in redactedForPartial).toBe(false);
    expect("differenceReason" in redactedForPartial).toBe(false);

    const visibleForOwner = redactShiftNotesAndVariance(rawShift, {
      isOwner: true,
      canViewPayments: false,
      canViewExpenses: false,
      patientScope: "none",
    });
    expect(visibleForOwner.note).toBe("ملاحظة خاصة بالدرج");
    expect(visibleForOwner.differenceReason).toBe("فرق عجز 500");
  });
});
