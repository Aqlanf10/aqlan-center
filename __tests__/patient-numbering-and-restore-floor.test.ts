import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const tempAuthorityDir = await mkdtemp(path.join(os.tmpdir(), "aqlan-numbering-auth-"));
const syntheticLineage = `lineage_test_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

vi.stubEnv("USE_LOCAL_DB", "true");
vi.stubEnv("NODE_ENV", "test");
vi.stubEnv("RAILWAY_PROJECT_ID", "");
vi.stubEnv("SESSION_SECRET", "numbering-restore-floor-secret-0123456789abcdef");
vi.stubEnv("PATIENT_NUMBERING_AUTHORITY_DIR", tempAuthorityDir);
vi.stubEnv("PATIENT_NUMBERING_LINEAGE", syntheticLineage);

let mockSession: {
  userId: number;
  username: string;
  displayName: string;
  role: "admin" | "reception" | "doctor";
} | null = null;

vi.mock("@/lib/session", () => ({
  requireSession: async () => mockSession,
}));

const db = await import("../lib/db");
const { parseCsv } = await import("../lib/patient-import");
const {
  inspectPatientNumbering,
  reconcileRestoredPatientNumbering,
} = await import("../lib/patient-numbering-authority");
const { planPatientNumbering } = await import("../lib/patient-numbering-policy");
const { planRestoredNumberingFloor } = await import("../lib/restore/numbering-floor-policy");
const { GET: getNumberingRoute, POST: postNumberingRoute } = await import(
  "../app/api/settings/patient-numbering/route"
);

let sovereignOwnerId = 0;
let regularAdminId = 0;

beforeAll(async () => {
  await db.ensureSchema();
  const pool = db.getPool();

  // Seed legacy patient numbers that must never be overwritten or renumbered
  await pool.query(`DELETE FROM patients`);
  await pool.query(
    `INSERT INTO patients (patient_number, full_name, phone)
     VALUES
       ('P-00042', 'مريض أرشيف تاريخي ١', '770100042'),
       ('OLD-1998', 'مريض أرشيف غير معياري ٢', '770101998')`,
  );
  await pool.query(`SELECT setval('patient_number_seq', 7000, false)`);

  // Seed independent Sovereign Owner vs Regular Admin
  await pool.query(`DELETE FROM users WHERE username IN ('sovereign_owner_test', 'regular_admin_test')`);
  const ownerInsert = await pool.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, is_owner)
     VALUES ('sovereign_owner_test', 'المالك المستقل', 'hash', 'admin', TRUE, TRUE)
     RETURNING id`,
  );
  sovereignOwnerId = Number(ownerInsert.rows[0]!.id);
  // Use the same persisted binding as the guarded live route. The legacy
  // is_owner column alone does not establish owner authority.
  await pool.query(
    `INSERT INTO staff_owner_bindings (singleton_id, owner_user_id, binding_version, verified_by)
       VALUES (1, $1, 'numbering-fixture-v1', 'verified:synthetic-test')
     ON CONFLICT (singleton_id) DO UPDATE SET
       owner_user_id = EXCLUDED.owner_user_id,
       binding_version = EXCLUDED.binding_version,
       verified_by = EXCLUDED.verified_by`,
    [sovereignOwnerId],
  );

  const managerInsert = await pool.query<{ id: number }>(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, is_owner)
     VALUES ('regular_admin_test', 'مدير غير مالك', 'hash', 'admin', TRUE, FALSE)
     RETURNING id`,
  );
  regularAdminId = Number(managerInsert.rows[0]!.id);
});

afterAll(async () => {
  await db.resetPoolForTesting();
  await rm(tempAuthorityDir, { recursive: true, force: true });
});

describe("Batch 2: Patient Numbering, Sovereign Owner Binding, Concurrency & Restore Floor", () => {
  it("starts default numbering at P-07000 while keeping legacy numbers untouched", async () => {
    const pool = db.getPool();
    const state = await inspectPatientNumbering(pool);
    expect(state.activePrefix).toBe("P");
    expect(state.nextPreview).toBe("P-07000");
    expect(state.legacyPreservedCount).toBe(2);
  });

  it("denies non-owner admin and reception from configuring prefix or starting number (403)", async () => {
    mockSession = {
      userId: regularAdminId,
      username: "regular_admin_test",
      displayName: "مدير غير مالك",
      role: "admin",
    };

    const getRes = await getNumberingRoute(new Request("http://localhost/api/settings/patient-numbering"));
    expect(getRes.status).toBe(200);
    const getPayload = await getRes.json();
    expect(getPayload.canConfigure).toBe(false);

    const adminPostRes = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: "AQ",
          next: "7000",
          reason: "محاولة تعديل من مدير غير مالك",
        }),
      }),
    );
    expect(adminPostRes.status).toBe(403);

    mockSession = {
      userId: 999,
      username: "reception_test",
      displayName: "الاستقبال",
      role: "reception",
    };
    const recPostRes = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: "AQ",
          next: "7000",
          reason: "محاولة تعديل من الاستقبال",
        }),
      }),
    );
    expect(recPostRes.status).toBe(403);
  });

  it("allows Sovereign Owner to configure prefix AQ starting at 7000, issues 2 concurrent patients cleanly, and preserves legacy numbers", async () => {
    mockSession = {
      userId: sovereignOwnerId,
      username: "sovereign_owner_test",
      displayName: "المالك المستقل",
      role: "admin",
    };

    const previewRes = await getNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering?prefix=AQ"),
    );
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();
    expect(preview.canConfigure).toBe(true);

    const saveRes = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: "AQ",
          next: "7000",
          expectedRevision: preview.revision,
          reason: "اعتماد بادئة المركز مع بدء الترقيم من 7000",
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saved = await saveRes.json();
    expect(saved.activePrefix).toBe("AQ");
    expect(saved.nextPreview).toBe("AQ-07000");

    // Issue 2 concurrent patients at the exact same time
    const [first, second] = await Promise.all([
      db.createPatient({
        fullName: "مريض متزامن أول",
        phone: "771007000",
        altPhone: null,
        gender: "male",
        birthYear: 1995,
        address: null,
        medicalAlert: null,
        note: null,
      }),
      db.createPatient({
        fullName: "مريض متزامن ثانٍ",
        phone: "771007001",
        altPhone: null,
        gender: "female",
        birthYear: 1997,
        address: null,
        medicalAlert: null,
        note: null,
      }),
    ]);

    expect([first.patientNumber, second.patientNumber].sort()).toEqual(["AQ-07000", "AQ-07001"]);

    // Verify legacy patient numbers were completely preserved
    const legacyRows = await db.getPool().query<{ patient_number: string }>(
      `SELECT patient_number FROM patients WHERE patient_number IN ('P-00042', 'OLD-1998') ORDER BY patient_number`,
    );
    expect(legacyRows.rows.map((r) => r.patient_number)).toEqual(["OLD-1998", "P-00042"]);

    // Reject rewinding below highest issued number even for Sovereign Owner
    const rewindPreview = await (
      await getNumberingRoute(new Request("http://localhost/api/settings/patient-numbering?prefix=AQ"))
    ).json();
    const rewindRes = await postNumberingRoute(
      new Request("http://localhost/api/settings/patient-numbering", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prefix: "AQ",
          next: "7000",
          expectedRevision: rewindPreview.revision,
          reason: "محاولة إعادة استخدام 7000 بعد صرفه",
        }),
      }),
    );
    expect(rewindRes.status).toBe(409);
  });

  it("protects highest issued number outside restored older backup and enforces floor across ALL 4 issuance paths", async () => {
    const pool = db.getPool();

    // Backup snapshot point is currently at AQ-07001.
    // Now issue AQ-07002 and AQ-07003 AFTER the backup was taken:
    const postBackupA = await db.createPatient({
      fullName: "مريض بعد النسخة ١",
      phone: "771007002",
      altPhone: null,
      gender: "male",
      birthYear: 1990,
      address: null,
      medicalAlert: null,
      note: null,
    });
    const postBackupB = await db.createPatient({
      fullName: "مريض بعد النسخة ٢",
      phone: "771007003",
      altPhone: null,
      gender: "female",
      birthYear: 1992,
      address: null,
      medicalAlert: null,
      note: null,
    });
    expect([postBackupA.patientNumber, postBackupB.patientNumber]).toEqual(["AQ-07002", "AQ-07003"]);

    // Simulate restoring the older database backup (rewinding DB patients, settings, and sequence back to AQ-07001!)
    await pool.query(`DELETE FROM patients WHERE patient_number IN ('AQ-07002', 'AQ-07003')`);
    await pool.query(`DELETE FROM settings WHERE key = '__owner.patient_numbering'`);
    await pool.query(`SELECT setval('patient_number_seq', 7001, true)`);

    // Verify DB itself now only contains up to AQ-07001, while external authority outside the backup holds 7003
    const dbOnlyRows = await pool.query<{ patient_number: string }>(
      `SELECT patient_number FROM patients WHERE patient_number LIKE 'AQ-%' ORDER BY patient_number`,
    );
    expect(dbOnlyRows.rows.map((r) => r.patient_number)).toEqual(["AQ-07000", "AQ-07001"]);

    // Run post-restore reconciliation (same step wired into stagedRestore)
    const reconciled = await reconcileRestoredPatientNumbering(pool);
    expect(reconciled.ok).toBe(true);
    expect(reconciled.activePrefix).toBe("AQ");
    expect(reconciled.protectedThrough).toBe("7003");
    expect(reconciled.nextIssuable).toBe("AQ-07004");

    // Verify all 4 issuance paths obey the external floor (AQ-07004 .. AQ-07007):
    // Path 1: Ordinary registration (createPatient / createPatientWithDuplicateReview)
    const p1 = await db.createPatientWithDuplicateReview(
      {
        fullName: "مسار التسجيل المباشر بعد الاستعادة",
        phone: "772007004",
        altPhone: null,
        gender: "male",
        birthYear: 1988,
        address: null,
        medicalAlert: null,
        note: null,
      },
      true,
    );
    expect(p1.ok).toBe(true);
    if (!p1.ok) throw new Error("expected p1 ok");
    expect(p1.patient.patientNumber).toBe("AQ-07004");

    // Path 2: Walk-in visit file opening (ensureVisitPatient)
    const walkInVisit = await db.addVisit({
      patientName: "مسار فتح ملف زيارة بعد الاستعادة",
      patientPhone: "772007005",
      note: null,
    });
    const p2Open = await db.openVisitPatientFile(walkInVisit.id);
    expect(p2Open.ok).toBe(true);
    if (!p2Open.ok) throw new Error("expected walk-in file open");
    expect((await db.getPatient(p2Open.patientId))?.patientNumber).toBe("AQ-07005");

    // Path 3: CSV batch import (commitPatientImport)
    const csv = "الاسم,الهاتف,رقم الملف\nسعيد صالح الحداد,,555";
    const p3Import = await db.commitPatientImport({
      rows: parseCsv(csv),
      fileSha256: createHash("sha256").update(csv).digest("hex"),
      fileName: "post-restore-import.csv",
      today: "2026-11-27",
      includePossibleDuplicates: false,
      actor: "sovereign_owner_test",
      actorRole: "admin",
    });
    expect(p3Import.ok).toBe(true);
    if (!p3Import.ok) throw new Error(p3Import.reason);
    expect(p3Import.created[0]?.patientNumber).toBe("AQ-07006");

    // Path 4: Online booking confirmation (confirmBookingRequest)
    const bookingReq = await db.createBookingRequest(
      {
        fullName: "مسار تأكيد الحجز بعد الاستعادة",
        phone: "772007007",
        reason: "فحص",
        preferredDate: null,
        preferredPeriod: "any",
      },
      "post-restore-test",
    );
    const p4Booking = await db.confirmBookingRequest({
      id: bookingReq.id,
      date: "2026-11-28",
      time: "10:30",
      durationMinutes: 30,
    });
    expect(p4Booking).not.toBeNull();
    expect((await db.getPatient(p4Booking!.patientId))?.patientNumber).toBe("AQ-07007");

    // Pure PR #602 planners remain directly covered as well
    const directPlan = planPatientNumbering(
      { prefix: "BRW", next: "7000" },
      {
        prefix: "BRW",
        allocatedThrough: 0n,
        pendingNext: null,
        historicalThrough: 0n,
        historyComplete: true,
        revision: "rev-1",
      },
      "rev-1",
    );
    expect(directPlan).toEqual({
      ok: true,
      prefix: "BRW",
      next: "7000",
      preview: "BRW-07000",
      expectedRevision: "rev-1",
    });

    const restorePlan = planRestoredNumberingFloor(
      {
        prefix: "AQ",
        allocatedThrough: 7001n,
        pendingNext: null,
        historicalThrough: 7001n,
        historyComplete: true,
        revision: "rev-restore",
      },
      { lineage: syntheticLineage, generation: "gen_valid_0123456789abcdef" },
      {
        lineage: syntheticLineage,
        generation: "gen_valid_0123456789abcdef",
        prefix: "AQ",
        reservedThrough: 7007n,
      },
    );
    expect(restorePlan).toEqual({
      ok: true,
      prefix: "AQ",
      next: "7008",
      preview: "AQ-07008",
      expectedRevision: "rev-restore",
    });
  });
});
