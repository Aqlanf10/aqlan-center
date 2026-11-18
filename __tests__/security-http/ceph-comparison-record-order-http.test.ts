import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { LandmarkCode } from "../../lib/ceph";
import { buildCephCompletionWitness, cephProvenanceHash } from "../../lib/ceph-completion-provenance";
import { authedGet, harness, TEST_USERS } from "./_server";

async function seedVersionedLegacyCephPair(
  q: Client,
  patientId: number,
  actor: { userId: number; username: string },
  emptyBeforeMeasurements = false,
) {
  const sealedAt = "2025-02-01T12:00:00.000Z";
  const confirmedAt = "2025-02-01T12:00:00.000000Z";
  const sha = "b".repeat(64);
  const documentId = Number((await q.query(
    "INSERT INTO patient_documents(patient_id,kind,title,mime_type,size_bytes,sha256,storage_key,uploaded_by) VALUES($1,'imaging','SYN private image title','image/png',1,$2,'SYN/private.png','SYN') RETURNING id",
    [patientId, sha],
  )).rows[0].id);

  const createOne = async (newer: boolean, withMeasurements: boolean) => {
    const xrayDate = newer ? "2025-01-15" : "2024-01-15";
    const createdAt = newer ? "2024-01-01T12:00:00.000Z" : "2025-01-01T12:00:00.000Z";
    const calMm = newer ? 20 : 10;
    const mmPerPixel = newer ? 0.2 : 0.1;
    const analysisId = Number((await q.query(
      `INSERT INTO ceph_analyses
        (patient_id,document_id,status,ref_set,created_by,created_at,completed_by,completed_at,xray_date,
         cal_x1,cal_y1,cal_x2,cal_y2,cal_mm,mm_per_pixel)
       VALUES ($1,$2,'completed','builtin_default','SYN recorder',$3,$4,$5,$6,0,0,100,0,$7,$8) RETURNING id`,
      [patientId, documentId, createdAt, actor.username, sealedAt, xrayDate, calMm, mmPerPixel],
    )).rows[0].id);
    const landmarks: { code: LandmarkCode; x: number; y: number; source: "manual" }[] = [
      { code: "S", x: newer ? 200 : 100, y: 50, source: "manual" },
      { code: "N", x: newer ? 300 : 200, y: 50, source: "manual" },
      { code: "A", x: newer ? 250 : 150, y: 100, source: "manual" },
      { code: "Me", x: newer ? 250 : 150, y: 220, source: "manual" },
    ];
    for (const point of landmarks) {
      await q.query(
        "INSERT INTO ceph_landmarks(analysis_id,code,x,y,source,confirmed_by,confirmed_at) VALUES($1,$2,$3,$4,'manual',$5,$6)",
        [analysisId, point.code, point.x, point.y, actor.username, confirmedAt],
      );
    }
    const measurements = withMeasurements
      ? [{ code: "ANB", value: newer ? 2.25 : 4.125 }, { code: "FMA", value: 26.75 }, { code: "WITS", value: -1.125 }]
      : [];
    for (const row of measurements) {
      await q.query("INSERT INTO ceph_measurements(analysis_id,code,value) VALUES($1,$2,$3)", [analysisId, row.code, row.value]);
    }
    const witness = buildCephCompletionWitness({
      analysisId,
      actor,
      sealedAt,
      snapshot: {
        patientId,
        documentId,
        refSet: "builtin_default",
        calibration: { x1: 0, y1: 0, x2: 100, y2: 0, mm: calMm },
        mmPerPixel,
        landmarks,
        diagnosis: null,
      },
      image: { documentId, sha256: sha, width: null, height: null },
      landmarkReviews: landmarks.map(point => ({ code: point.code, confirmedBy: actor.username, confirmedAt })),
      referenceSet: {
        key: "builtin_default", name: "Synthetic references", population: null,
        ageMin: null, ageMax: null, sex: null, version: "v1", active: true, values: [],
      },
      measurements,
    });
    await q.query(
      `INSERT INTO ceph_completion_provenance
        (analysis_id,schema_version,witness,witness_sha256,actor_user_id,sealed_by,sealed_at)
       VALUES ($1,1,$2::jsonb,$3,$4,$5,$6)`,
      [analysisId, JSON.stringify(witness), cephProvenanceHash(witness), actor.userId, actor.username, sealedAt],
    );
    return analysisId;
  };

  const before = await createOne(false, !emptyBeforeMeasurements);
  const after = await createOne(true, true);
  return { before, after, document: documentId, patientId };
}

let h: Awaited<ReturnType<typeof harness>>, db: Client;
let doctorActor: { userId: number; username: string };
let ids: Awaited<ReturnType<typeof seedVersionedLegacyCephPair>>;
beforeAll(async () => {
  h = await harness(); db = new Client({ connectionString: h.seeded.dbUrl, ssl: false }); await db.connect();
  const doctorRow = (await db.query<{ id: number; party_id: number }>("SELECT id, party_id FROM users WHERE username=$1", [TEST_USERS.doctorA.username])).rows[0];
  doctorActor = { userId: doctorRow.id, username: TEST_USERS.doctorA.username };
  const patient = (await db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,'SYN legacy ceph order',$2) RETURNING id", [`SYN-CEPH-ORDER-${randomUUID()}`, doctorRow.party_id])).rows[0].id;
  ids = await seedVersionedLegacyCephPair(db, patient, doctorActor);
}, 120_000);
afterAll(async () => { await db?.end(); });
it.each(["compare", "superimpose"])("legacy %s orders actual stored imaging dates before contrary registration dates", async endpoint => {
  for (const [first, second] of [[ids.before, ids.after], [ids.after, ids.before]]) {
    const response = await authedGet(`/api/ceph/${endpoint}?first=${first}&second=${second}`, h.sessions.doctorA);
    expect(response.status).toBe(200); const body = await response.json();
    expect(Number(body.before.id)).toBe(ids.before); expect(Number(body.after.id)).toBe(ids.after);
    expect(body.before.xrayDate).toBe("2024-01-15"); expect(body.after.xrayDate).toBe("2025-01-15");
  }
});
it("legacy comparison never replaces missing approved measurements with today's computed values", async () => {
  const empty = await seedVersionedLegacyCephPair(db, ids.patientId, doctorActor, true);
  const response = await authedGet(`/api/ceph/compare?first=${empty.before}&second=${empty.after}`, h.sessions.doctorA);
  expect(response.status).toBe(200); const body = await response.json();
  const saved = [body.before, body.after].find(study => Number(study.id) === empty.before);
  expect(saved.status).toBe("completed"); expect(saved.measurements).toEqual([]);
  expect((await db.query("SELECT count(*)::int n FROM ceph_measurements WHERE analysis_id=$1", [empty.before])).rows[0].n).toBe(0);
});
