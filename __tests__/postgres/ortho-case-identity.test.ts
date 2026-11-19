import { createHash, randomUUID } from "node:crypto";
import { responsibilityAdminFixture } from "./_responsibility-admin-fixture";
import { hashPassword, sessionCredentialVersion, type SessionPayload } from "../../lib/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { DEFAULT_SPECIALTY_TEMPLATES } from "../../lib/specialty-templates";
import { parseLegacyTreatmentRequest } from "../../lib/legacy-treatment";
import { computeAll, MEASUREMENTS, REQUIRED_LANDMARKS, type LandmarkMap } from "../../lib/ceph";
import { checkBaselineDraft } from "../../lib/ortho-baseline";

/**
 * (ORTHO-ID) هوية حالة التقويم: جسرها العام وسلالة دراسات Ceph — على PostgreSQL 18، ببيانات اصطناعية.
 *
 * يثبّت ما يلي دون أي كاتب مالي جديد:
 *  - تصحيح دراسة Ceph يحتفظ بالمريض والحالة والمرحلة وتاريخ الأشعة والجهاز والمرجع، ولا يعيد T2/T3 إلى T1.
 *  - التقويم السابق (baseline) والاتفاق التاريخي يلتقيان في سياق واحد بأي ترتيب، بلا اتفاق/رصيد/حالة ثانية.
 *  - نطاق الفك واحد بين الجسر العام وحالة التقويم مهما اختلف مسار الإنشاء.
 */

assertRealPostgresUrl();
stubPostgresEnv();

const db = await import("../../lib/db");
let responsibilityAdmin: SessionPayload;
const { createLegacyTreatment } = await import("../../lib/legacy-treatment-db");
const { createLinkedInvoice } = await import("../../lib/invoice-linkage-db");
const { invoiceRequestFingerprint } = await import("../../lib/invoice-clinical-linkage");
const {
  ensureSchema, getPool, resetPoolForTesting, recordOrthoBaseline, createOrthoCase, createClinicalCase,
  listPatientCases, createCephAnalysis, updateCephCalibration, completeCephAnalysis, duplicateCephAnalysis,
} = db;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await getPool().query(sql, params)).rows as T[];
}

const TODAY = "2026-10-06";
let doctor = 0;
let completionSession: SessionPayload;
let orthoService = 0;
let fixture = 0;

beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await ensureSchema();
  responsibilityAdmin = await responsibilityAdminFixture("synthetic-ortho-case-identity-admin");
  process.env.SESSION_SECRET ||= `${randomUUID()}${randomUUID()}`;
  const passwordHash = await hashPassword(randomUUID());
  const actorId = (await q<{ id: number }>(`INSERT INTO users(username,display_name,password_hash,role,is_active)
    VALUES('ortho-id-test','Synthetic Ceph signer',$1,'admin',true) RETURNING id`, [passwordHash]))[0].id;
  completionSession = { userId: actorId, username: "ortho-id-test", role: "admin", expiresAt: Date.now() + 3_600_000,
    credentialVersion: sessionCredentialVersion(passwordHash) };
  doctor = (await q<{ id: number }>(`INSERT INTO parties (kind, name) VALUES ('doctor', 'Synthetic Doctor') RETURNING id`))[0].id;
  orthoService = (await q<{ id: number }>(
    `INSERT INTO services (name, price_minor, is_active, price_configured, category)
     VALUES ('Synthetic ortho', 100000, TRUE, TRUE, 'ortho') RETURNING id`))[0].id;
}, 180_000);
afterAll(async () => { await resetPoolForTesting(); });

const newPatient = async (label: string) => (await q<{ id: number }>(
  `INSERT INTO patients (patient_number, full_name) VALUES ($1, $2) RETURNING id`,
  [`SYN-ID-${++fixture}`, `Synthetic ${label}`]))[0].id;

/* ───────────────────────────── Ceph: سلالة التصحيح ───────────────────────────── */

async function approvedStudy(patientId: number, over: {
  orthoCaseId: number | null; phase: "pretreatment" | "during" | "posttreatment" | "followup";
  xrayDate: string | null; device: string | null; refSet?: string;
}) {
  const [document] = await q<{ id: number }>(
    `INSERT INTO patient_documents (patient_id, kind, title, mime_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1, 'imaging', 'Synthetic image', 'image/jpeg', 1, $2, $3, 'ortho-id-test') RETURNING id`,
    [patientId, createHash("sha256").update(`synthetic-${fixture}-${over.phase}`).digest("hex"), `synthetic/${fixture}-${over.phase}.jpg`]);
  const created = await createCephAnalysis({
    patientId, documentId: document.id, createdBy: "ortho-id-test", orthoCaseId: over.orthoCaseId,
    phase: over.phase, xrayDate: over.xrayDate, device: over.device, refSet: over.refSet ?? "builtin_default",
  });
  if (!created.ok) throw new Error(created.message);
  const analysisId = Number(created.id);
  if (!Number.isSafeInteger(analysisId) || analysisId <= 0) throw new Error("Invalid synthetic analysis identity");
  const calibrated = await updateCephCalibration(analysisId, { x1: 0, y1: 0, x2: 100, y2: 0, mm: 50 }, "ortho-id-test", { calibration: null, mmPerPixel: null });
  if (!calibrated.ok) throw new Error(calibrated.message);
  // Defined synthetic geometry from the ceph arithmetic fixture. Arbitrary
  // index-derived points can be collinear and must not bypass the completion gate.
  const points: LandmarkMap = {
    S: { x: 100, y: 20 }, N: { x: 169, y: 12 }, A: { x: 167.57, y: 71.98 },
    B: { x: 163.84, y: 99.85 }, Pog: { x: 164.03, y: 106.87 }, Me: { x: 160, y: 125 },
    Gn: { x: 161.5, y: 115.5 }, Go: { x: 82.97, y: 89.08 }, Or: { x: 160, y: 45 },
    Po: { x: 100, y: 45 }, U1A: { x: 160, y: 54 }, U1: { x: 174.08, y: 91.44 },
    L1A: { x: 149, y: 119.2 }, L1: { x: 168, y: 84 },
    OcclA: { x: 170, y: 68 }, OcclP: { x: 100, y: 55.3 },
  };
  const values = computeAll(points, 0.5);
  expect(MEASUREMENTS.filter(definition => definition.needs.every(code => points[code] != null)
    && !Number.isFinite(values.find(value => value.code === definition.code)?.value))).toEqual([]);
  for (const code of REQUIRED_LANDMARKS) {
    await q(`INSERT INTO ceph_landmarks (analysis_id, code, x, y, source, confirmed_by) VALUES ($1, $2, $3, $4, 'manual', 'ortho-id-test')`,
      [analysisId, code, points[code]!.x, points[code]!.y]);
  }
  const reviewed = await db.getCephStudy(analysisId);
  if (!reviewed) throw new Error("Synthetic study missing");
  if (reviewed.completionSources.state !== "available") throw new Error("Synthetic sources unavailable");
  const completed = await completeCephAnalysis(analysisId, "ortho-id-test", {
    patientId: reviewed.analysis.patientId, documentId: reviewed.analysis.documentId, refSet: reviewed.analysis.refSet,
    calibration: reviewed.analysis.calibration, mmPerPixel: reviewed.analysis.mmPerPixel,
    landmarks: reviewed.landmarks, diagnosis: reviewed.diagnosis,
  }, completionSession, reviewed.completionSources.identity);
  if (!completed.ok) throw new Error(completed.message);
  return { id: analysisId, documentId: document.id };
}

const readStudyRow = async (id: number) => (await q<{
  patient_id: number; document_id: number; ortho_case_id: number | null; phase: string; xray_date: string | null;
  device: string | null; ref_set: string; study_kind: string; status: string; mm_per_pixel: number | null;
  completed_at: string | null;
}>(
  `SELECT patient_id, document_id, ortho_case_id, phase, xray_date::text AS xray_date, device, ref_set, study_kind,
          status, mm_per_pixel, completed_at::text AS completed_at
     FROM ceph_analyses WHERE id = $1`, [id]))[0];

describe("(ORTHO-ID) Ceph correction lineage", () => {
  it.each([
    { phase: "during" as const, xrayDate: "2026-03-14", device: "Synthetic device A" },
    { phase: "posttreatment" as const, xrayDate: "2026-08-02", device: "Synthetic device B" },
    { phase: "followup" as const, xrayDate: null, device: null },
  ])("a correction of a $phase study stays a $phase study of the same patient, case, date, device and reference", async (study) => {
    const patientId = await newPatient(`ceph ${study.phase}`);
    const ortho = await createOrthoCase({
      patientId, appliance: "fixed_metal", arches: "both", slot: "022", bracketSystem: null, startDate: "2026-01-10",
      plannedMonths: 18, planId: null, note: null, createdBy: "ortho-id-test",
    });
    if (!ortho.ok) throw new Error(ortho.message);
    const original = await approvedStudy(patientId, { orthoCaseId: ortho.id, ...study });
    const before = await readStudyRow(original.id);

    const copy = await duplicateCephAnalysis(original.id, "ortho-id-test");
    if (!copy.ok) throw new Error(copy.message);
    const after = await readStudyRow(copy.id);

    expect(after).toMatchObject({
      patient_id: before.patient_id, document_id: before.document_id, ortho_case_id: ortho.id,
      phase: study.phase, xray_date: study.xrayDate, device: study.device,
      ref_set: before.ref_set, study_kind: before.study_kind, status: "draft", mm_per_pixel: before.mm_per_pixel,
    });
    // The approved original is untouched and keeps its own certificate.
    expect(await readStudyRow(original.id)).toEqual(before);
  });
});

describe("(ORTHO-ID) Ceph correction from an older case or a local reference set", () => {
  it("a correction of a study on a closed older case stays on that case while the patient has another active case", async () => {
    const patientId = await newPatient("ceph older case");
    const make = async (startDate: string) => {
      const created = await createOrthoCase({
        patientId, appliance: "fixed_metal", arches: "both", slot: "022", bracketSystem: null, startDate,
        plannedMonths: 12, planId: null, note: null, createdBy: "ortho-id-test",
      });
      if (!created.ok) throw new Error(created.message);
      return created.id;
    };
    const older = await make("2024-01-10");
    const study = await approvedStudy(patientId, { orthoCaseId: older, phase: "posttreatment", xrayDate: "2025-02-01", device: null });
    await q(`UPDATE ortho_cases SET status = 'completed', closed_at = NOW() WHERE id = $1`, [older]);
    const active = await make("2026-01-10");

    const copy = await duplicateCephAnalysis(study.id, "ortho-id-test");
    if (!copy.ok) throw new Error(copy.message);
    const row = await readStudyRow(copy.id);
    expect(row.ortho_case_id).toBe(older);
    expect(row.ortho_case_id).not.toBe(active);
    expect(row.phase).toBe("posttreatment");
  });

  it("a non-default reference set survives the correction", async () => {
    await q(`INSERT INTO ceph_reference_sets (key, name, created_by) VALUES ('synthetic_local', 'Synthetic local set', 'ortho-id-test')
             ON CONFLICT (key) DO NOTHING`);
    const patientId = await newPatient("ceph local ref");
    const study = await approvedStudy(patientId, { orthoCaseId: null, phase: "during", xrayDate: "2026-05-05", device: null, refSet: "synthetic_local" });
    const copy = await duplicateCephAnalysis(study.id, "ortho-id-test");
    if (!copy.ok) throw new Error(copy.message);
    expect((await readStudyRow(copy.id)).ref_set).toBe("synthetic_local");
    expect((await readStudyRow(study.id)).ref_set).toBe("synthetic_local");
  });
});

/* ──────────────────── الجسر العام: baseline × الاتفاق التاريخي ──────────────────── */

const legacy = (patientId: number, scope: "both" | "upper" | "lower", key: string) => {
  const parsed = parseLegacyTreatmentRequest({
    currency: "YER", agreedAmount: "300000", previouslyPaidAmount: "120000", historicalAsOf: "2026-09-30",
    serviceId: orthoService, scope, idempotencyKey: key,
  }, TODAY);
  if (!parsed.ok) throw new Error(parsed.message);
  return createLegacyTreatment({
    patientId, request: parsed.value, actor: "admin", actorRole: "admin", canEditOpening: true,
    templates: DEFAULT_SPECIALTY_TEMPLATES,
  });
};
const baseline = (patientId: number, arches: "both" | "upper" | "lower") => {
  const draft = checkBaselineDraft({
    phase: "working", financialMode: "opening_balance", monthsElapsed: 10, monthsRemaining: 8, arches,
    remainingObjectives: "Synthetic remaining objective",
  }, TODAY);
  if (!draft.ok) throw new Error(draft.message);
  return recordOrthoBaseline({ admittedSession: responsibilityAdmin, ...draft.value, responsibleDoctorId: doctor, patientId, actor: "dr", actorRole: "doctor" });
};
const footprint = async (patientId: number) => (await q<Record<string, number | string | null>>(
  `SELECT (SELECT COUNT(*)::int FROM clinical_cases WHERE patient_id = $1) AS cases,
          (SELECT COUNT(*)::int FROM ortho_cases WHERE patient_id = $1) AS ortho,
          (SELECT COUNT(*)::int FROM legacy_treatment_agreements WHERE patient_id = $1) AS agreements,
          (SELECT COUNT(*)::int FROM plan_items i JOIN treatment_plans t ON t.id = i.plan_id WHERE t.patient_id = $1) AS items,
          (SELECT COUNT(*)::int FROM invoices WHERE patient_id = $1) AS invoices,
          (SELECT COUNT(*)::int FROM payments WHERE patient_id = $1) AS payments,
          (SELECT COALESCE(SUM(amount_minor), 0)::text FROM patient_opening_balances WHERE patient_id = $1) AS opening`,
  [patientId]))[0];

describe("(ORTHO-ID) one orthodontic context whichever of baseline / legacy agreement comes first", () => {
  it("legacy agreement first, baseline second: the baseline reuses the legacy case — nothing duplicated", async () => {
    const patientId = await newPatient("legacy-then-baseline");
    const first = await legacy(patientId, "both", "ortho-id:legacy-first");
    if (!first.ok) throw new Error(first.reason);
    const afterLegacy = await footprint(patientId);

    const second = await baseline(patientId, "both");
    if (!second.ok) throw new Error(second.reason);

    expect(await footprint(patientId)).toEqual({ ...afterLegacy, ortho: 1 });
    const cases = await listPatientCases(patientId);
    expect(cases).toHaveLength(1);
    expect(await q(`SELECT ortho_case_id FROM clinical_cases WHERE patient_id = $1`, [patientId]))
      .toEqual([{ ortho_case_id: second.id }]);
    expect(afterLegacy).toMatchObject({ opening: "180000", agreements: 1, invoices: 0, payments: 0 });
  });

  it("baseline first, legacy agreement second: the agreement bridges the baseline case — nothing duplicated", async () => {
    const patientId = await newPatient("baseline-then-legacy");
    const first = await baseline(patientId, "both");
    if (!first.ok) throw new Error(first.reason);
    const second = await legacy(patientId, "both", "ortho-id:baseline-first");
    if (!second.ok) throw new Error(second.reason);

    expect(await footprint(patientId)).toMatchObject({ cases: 1, ortho: 1, agreements: 1, items: 1, invoices: 0, payments: 0, opening: "180000" });
    expect(await q(`SELECT ortho_case_id FROM clinical_cases WHERE patient_id = $1`, [patientId]))
      .toEqual([{ ortho_case_id: first.id }]);
  });

  it("legacy agreement for both jaws, baseline for one jaw: refused with nothing written", async () => {
    const patientId = await newPatient("scope-conflict");
    const first = await legacy(patientId, "both", "ortho-id:scope-conflict");
    if (!first.ok) throw new Error(first.reason);
    const before = await footprint(patientId);
    const audits = (await q<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'ortho.baseline'`))[0].n;

    expect(await baseline(patientId, "upper")).toMatchObject({ ok: false });

    expect(await footprint(patientId)).toEqual(before);
    expect((await q<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'ortho.baseline'`))[0].n).toBe(audits);
  });

  it("two concurrent baseline writes still leave exactly one case", async () => {
    const patientId = await newPatient("baseline-race");
    const results = await Promise.all([baseline(patientId, "both"), baseline(patientId, "both")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await footprint(patientId)).toMatchObject({ ortho: 1 });
  });
});

describe("(ORTHO-ID) jaw scope is one value in the general bridge and the ortho case", () => {
  it.each([
    { arches: "upper" as const, label: "الفك العلوي" },
    { arches: "lower" as const, label: "الفك السفلي" },
    { arches: "both" as const, label: "الفكّان" },
  ])("a bridge of a $arches ortho case carries the site $label whatever the caller typed", async ({ arches, label }) => {
    const patientId = await newPatient(`bridge-${arches}`);
    const ortho = await createOrthoCase({
      patientId, appliance: "fixed_metal", arches, slot: "022", bracketSystem: null, startDate: "2026-01-10",
      plannedMonths: 18, planId: null, note: null, createdBy: "ortho-id-test",
    });
    if (!ortho.ok) throw new Error(ortho.message);
    const bridged = await createClinicalCase({ admittedSession: responsibilityAdmin,
      patientId, specialty: "orthodontics", title: "Synthetic bridge", site: null, problem: null,
      responsiblePartyId: null, orthoCaseId: ortho.id, actor: "reception",
    });
    if (!bridged.ok) throw new Error(bridged.reason);
    expect(bridged.case.site).toBe(label);
  });

  it("a later ortho invoice for the same jaw reuses the bridged case instead of opening a second public case", async () => {
    const patientId = await newPatient("invoice-after-bridge");
    const ortho = await createOrthoCase({
      patientId, appliance: "fixed_metal", arches: "upper", slot: "022", bracketSystem: null, startDate: "2026-01-10",
      plannedMonths: 18, planId: null, note: null, createdBy: "ortho-id-test",
    });
    if (!ortho.ok) throw new Error(ortho.message);
    const bridged = await createClinicalCase({ admittedSession: responsibilityAdmin,
      patientId, specialty: "orthodontics", title: "Synthetic bridge", site: null, problem: null,
      responsiblePartyId: null, orthoCaseId: ortho.id, actor: "reception",
    });
    if (!bridged.ok) throw new Error(bridged.reason);

    const items = [{
      serviceId: orthoService, category: "ortho", doctorId: doctor, description: "Synthetic ortho", quantity: 1,
      unitPriceMinor: 100_000, toothCode: null, caseId: null, sessions: null, surfaces: null, episodeTeeth: null, scope: "upper",
    }];
    await createLinkedInvoice({
      patientId, baseCurrency: "YER", discountMinor: 0, note: null, createdBy: "reception", actorRole: "reception",
      items, templates: DEFAULT_SPECIALTY_TEMPLATES, idempotencyKey: "ortho-id:invoice-after-bridge",
      requestHash: invoiceRequestFingerprint({ patientId, currency: "YER", discountMinor: 0, items }), auditDetails: {},
    });

    const rows = await q<{ id: number; ortho_case_id: number | null }>(
      `SELECT id, ortho_case_id FROM clinical_cases WHERE patient_id = $1 AND specialty = 'orthodontics' ORDER BY id`, [patientId]);
    expect(rows).toEqual([{ id: bridged.case.id, ortho_case_id: ortho.id }]);
  });
});

describe("(ORTHO-ID) bridge failures write nothing", () => {
  const shell = (patientId: number, title: string) => q<{ id: number }>(
    `INSERT INTO clinical_cases (patient_id, specialty, title, site, created_by, origin)
     VALUES ($1, 'orthodontics', $2, 'الفكّان', 'ortho-id-test', 'invoice') RETURNING id`, [patientId, title]);

  it("several eligible public shells are ambiguous: baseline and the doctor's entry both refuse and leave every row as it was", async () => {
    const patientId = await newPatient("two shells");
    await shell(patientId, "Synthetic shell 1");
    const second = await shell(patientId, "Synthetic shell 2").catch((error: Error) => error);
    if (second instanceof Error) {
      // The database itself forbids a second open orthodontic shell: the ambiguity cannot occur, which is the stronger guarantee.
      expect(second.message).toMatch(/duplicate key|unique/i);
      return;
    }
    const before = await footprint(patientId);
    expect(await baseline(patientId, "both")).toEqual({ ok: false, reason: "bridge_conflict" });
    const entry = await createOrthoCase({
      patientId, appliance: "fixed_metal", arches: "both", slot: "022", bracketSystem: null, startDate: "2026-01-10",
      plannedMonths: 12, planId: null, note: null, createdBy: "ortho-id-test",
    });
    expect(entry.ok).toBe(false);
    expect(await footprint(patientId)).toEqual(before);
    expect(await q(`SELECT 1 FROM clinical_cases WHERE patient_id = $1 AND ortho_case_id IS NOT NULL`, [patientId])).toHaveLength(0);
  });

  it("an audit failure after the bridge rolls back the case, the bridge and the bridge audit row", async () => {
    const patientId = await newPatient("audit failure");
    const first = await legacy(patientId, "both", "ortho-id:audit-failure");
    if (!first.ok) throw new Error(first.reason);
    const before = await footprint(patientId);
    await q(`CREATE OR REPLACE FUNCTION ortho_id_fail_baseline_audit() RETURNS TRIGGER AS $f$
             BEGIN IF NEW.action = 'ortho.baseline' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $f$ LANGUAGE plpgsql`);
    await q(`CREATE TRIGGER ortho_id_fail_baseline_audit BEFORE INSERT ON audit_log
             FOR EACH ROW EXECUTE FUNCTION ortho_id_fail_baseline_audit()`);
    try {
      await expect(baseline(patientId, "both")).rejects.toThrow(/synthetic audit failure/);
    } finally {
      await q(`DROP TRIGGER ortho_id_fail_baseline_audit ON audit_log`);
      await q(`DROP FUNCTION ortho_id_fail_baseline_audit()`);
    }
    expect(await footprint(patientId)).toEqual(before);
    expect(await q(`SELECT 1 FROM clinical_cases WHERE patient_id = $1 AND ortho_case_id IS NOT NULL`, [patientId])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM audit_log WHERE action = 'ortho.plan_link' AND entity_id = $1::text`, [patientId])).toHaveLength(0);
    // The write path is healthy again once the failing trigger is gone.
    expect((await baseline(patientId, "both")).ok).toBe(true);
  });

  it("a baseline racing a legacy agreement for the same patient never leaves two orthodontic contexts", async () => {
    for (let round = 0; round < 4; round += 1) {
      const patientId = await newPatient(`race ${round}`);
      const [agreement, recorded] = await Promise.all([
        legacy(patientId, "both", `ortho-id:race-${round}`), baseline(patientId, "both"),
      ]);
      const state = await footprint(patientId);
      expect(state.ortho).toBe(recorded.ok ? 1 : 0);
      expect(state.agreements).toBe(agreement.ok ? 1 : 0);
      expect(state.opening).toBe(agreement.ok ? "180000" : "0");
      expect(state.invoices).toBe(0);
      expect(state.payments).toBe(0);
      const cases = await q<{ ortho_case_id: number | null }>(
        `SELECT ortho_case_id FROM clinical_cases WHERE patient_id = $1 AND specialty = 'orthodontics'`, [patientId]);
      expect(cases.length).toBeLessThanOrEqual(1);
      if (agreement.ok && recorded.ok) {
        expect(cases).toHaveLength(1);
        expect(cases[0].ortho_case_id).not.toBeNull();
      }
    }
  });
});

describe("(ORTHO-ID) bridge creation is not responsibility reassignment", () => {
  async function ownedShell(label: string, sameOwner = false) {
    const patientId = await newPatient(label);
    const [incoming] = await q<{ id: number }>("INSERT INTO parties(kind,name) VALUES ('doctor',$1) RETURNING id", [`Synthetic baseline clinician ${fixture}`]);
    const passwordHash = "synthetic-baseline-existing-access-hash";
    const username = `synthetic-baseline-owner-${fixture}`;
    const [user] = await q<{ id: number }>("INSERT INTO users(username,display_name,password_hash,role,party_id) VALUES ($1,$1,$2,'doctor',$3) RETURNING id", [username,passwordHash,incoming.id]);
    // An independent preexisting witness makes initial self-assignment legitimate;
    // it must not permit replacing another case's established current owner.
    await q("UPDATE patients SET primary_doctor_id=$2 WHERE id=$1", [patientId,incoming.id]);
    const shellDoctorId = sameOwner ? incoming.id : doctor;
    const [shell] = await q<{ id: number }>(`INSERT INTO clinical_cases(patient_id,specialty,title,site,created_by,origin,responsible_party_id)
      VALUES ($1,'orthodontics','Synthetic established shell','الفكّان','synthetic','invoice',$2) RETURNING id`, [patientId,shellDoctorId]);
    const { sessionCredentialVersion } = await import("../../lib/auth");
    const admitted: SessionPayload = { userId:user.id,username,role:"doctor",partyId:incoming.id,
      credentialVersion:sessionCredentialVersion(passwordHash),expiresAt:Date.now()+3_600_000 };
    const draft = checkBaselineDraft({ phase:"working", financialMode:"opening_balance", monthsElapsed:10, monthsRemaining:8,
      arches:"both",remainingObjectives:"Synthetic remaining objective" },TODAY);
    if (!draft.ok) throw new Error(draft.message);
    return { patientId, shell, shellDoctorId, incoming, admitted, draft: draft.value };
  }
  it("rejects baseline self-assignment over a different established shell owner and rolls back", async () => {
    const f = await ownedShell("different established owner");
    expect(await db.doctorOwnsPatient(f.incoming.id,f.patientId)).toBe(true);
    const before = await footprint(f.patientId);
    const auditBefore = await q("SELECT id FROM audit_log WHERE entity='patient' AND entity_id=$1 ORDER BY id", [String(f.patientId)]);
    const result = await recordOrthoBaseline({ ...f.draft,patientId:f.patientId,responsibleDoctorId:f.incoming.id,
      admittedSession:f.admitted,actor:f.admitted.username,actorRole:"doctor" });
    expect(result).toEqual({ok:false,reason:"bridge_conflict"});
    expect(await footprint(f.patientId)).toEqual(before);
    expect(await q("SELECT responsible_party_id,ortho_case_id FROM clinical_cases WHERE id=$1",[f.shell.id])).toEqual([{responsible_party_id:f.shellDoctorId,ortho_case_id:null}]);
    expect(await q("SELECT id FROM audit_log WHERE entity='patient' AND entity_id=$1 ORDER BY id",[String(f.patientId)])).toEqual(auditBefore);
  });
  it("allows the same established owner to create the canonical baseline", async () => {
    const f = await ownedShell("same established owner",true);
    const result = await recordOrthoBaseline({ ...f.draft,patientId:f.patientId,responsibleDoctorId:f.incoming.id,
      admittedSession:f.admitted,actor:f.admitted.username,actorRole:"doctor" });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(await q("SELECT responsible_party_id,ortho_case_id FROM clinical_cases WHERE id=$1",[f.shell.id])).toEqual([{responsible_party_id:f.incoming.id,ortho_case_id:result.id}]);
  });
  it("preserves an established bridge owner when the new canonical case has no owner", async () => {
    const f = await ownedShell("unset canonical owner");
    const result = await createOrthoCase({patientId:f.patientId,appliance:"fixed_metal",arches:"both",slot:"022",bracketSystem:null,
      startDate:TODAY,plannedMonths:12,planId:null,note:null,createdBy:f.admitted.username});
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    const { readReturnBookingContext } = await import("../../lib/return-booking-context");
    expect(await readReturnBookingContext(getPool(),f.patientId,{kind:"ortho_case",id:result.id})).toMatchObject({ok:true,doctorId:f.shellDoctorId});
    expect(await q("SELECT responsible_doctor_id FROM ortho_cases WHERE id=$1",[result.id])).toEqual([{responsible_doctor_id:null}]);
  });
});
