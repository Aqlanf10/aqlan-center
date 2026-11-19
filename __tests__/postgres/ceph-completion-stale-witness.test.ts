import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";
import { REQUIRED_LANDMARKS } from "../../lib/ceph";
import { sessionCredentialVersion } from "../../lib/auth";
assertRealPostgresUrl(); stubPostgresEnv();
const storageDir = mkdtempSync(join(tmpdir(), "syn-ceph-stale-"));
vi.stubEnv("DOCUMENT_STORAGE_DIR", storageDir);
vi.stubEnv("SESSION_SECRET", "synthetic-ceph-stale-witness-session-secret-0123456789");
const db = await import("../../lib/db");
let actorUserId = 0;
beforeAll(async () => {
  await dropPublicSchema(process.env.DATABASE_URL!);
  await db.ensureSchema();
  actorUserId = (await db.getPool().query<{ id: number }>("INSERT INTO users(username,display_name,password_hash,role,is_active) VALUES('SYN examiner','SYN examiner','syn-hash','admin',TRUE) RETURNING id")).rows[0].id;
}, 180000);
afterAll(async () => { await db.resetPoolForTesting(); rmSync(storageDir, { recursive: true, force: true }); });
const VALID: Record<string, { x: number; y: number }> = {
  S: { x: 100, y: 100 }, N: { x: 169, y: 92 }, A: { x: 167.57, y: 151.98 },
  B: { x: 163.84, y: 179.85 }, Pog: { x: 164.03, y: 186.87 }, Me: { x: 160, y: 205 },
  Go: { x: 82.97, y: 169.08 }, Or: { x: 160, y: 125 }, Po: { x: 100, y: 125 },
  U1A: { x: 160, y: 134 }, U1: { x: 174.08, y: 171.44 },
  L1A: { x: 149, y: 199.2 }, L1: { x: 168, y: 164 },
  OcclA: { x: 170, y: 148 }, OcclP: { x: 100, y: 135.3 }, Gn: { x: 161.5, y: 195.5 },
};
async function scenario(key: string, degenerate: boolean) {
  const q = db.getPool();
  const imgBytes = Buffer.from(`SYN-PNG-${key}`);
  const sha256 = createHash("sha256").update(imgBytes).digest("hex");
  const storageKey = `SYN/${key}.png`;
  mkdirSync(join(storageDir, "SYN"), { recursive: true });
  writeFileSync(join(storageDir, storageKey), imgBytes);
  const patient = (await q.query("INSERT INTO patients(patient_number,full_name) VALUES($1,$1) RETURNING id", [`SYN-CEPH-COMPLETE-${key}`])).rows[0].id;
  const document = (await q.query("INSERT INTO patient_documents(patient_id,kind,title,mime_type,size_bytes,sha256,storage_key,uploaded_by) VALUES($1,'imaging','SYN image','image/png',$2,$3,$4,'SYN') RETURNING id", [patient, imgBytes.length, sha256, storageKey])).rows[0].id;
  const id = Number((await q.query("INSERT INTO ceph_analyses(patient_id,document_id,status,created_by,cal_x1,cal_y1,cal_x2,cal_y2,cal_mm,mm_per_pixel) VALUES($1,$2,'draft','SYN',0,0,100,0,50,0.5) RETURNING id", [patient, document])).rows[0].id);
  for (const [i, code] of REQUIRED_LANDMARKS.entries()) {
    const pt = VALID[code] ?? { x: 40 + (i * 37) % 400, y: 30 + (i * 53) % 380 };
    await q.query("INSERT INTO ceph_landmarks(analysis_id,code,x,y,source,confirmed_by) VALUES($1,$2,$3,$4,'manual','SYN')", [id, code, degenerate ? 1 : pt.x, degenerate ? 1 : pt.y]);
  }
  await q.query("INSERT INTO ceph_measurements(analysis_id,code,value) VALUES($1,'ANB',99)", [id]);
  const detail = (await db.getCephStudy(id))!;
  expect(detail.completionSources.state).toBe("available");
  const snapshot = {
    patientId: detail.analysis.patientId, documentId: detail.analysis.documentId, refSet: detail.analysis.refSet,
    calibration: detail.analysis.calibration!, mmPerPixel: detail.analysis.mmPerPixel!,
    landmarks: detail.landmarks.map(l => ({ code: l.code, x: l.x, y: l.y, source: l.source })),
    diagnosis: null,
  };
  const session = { userId: actorUserId, username: "SYN examiner", role: "admin" as const, expiresAt: Date.now() + 60_000, credentialVersion: sessionCredentialVersion("syn-hash") };
  const sources = detail.completionSources.state === "available" ? detail.completionSources.identity : null;
  return { id, complete: () => db.completeCephAnalysis(id, "SYN examiner", snapshot, session, sources) };
}
it("baseline legitimate geometry completes and refreshes its current known measurement", async () => {
  const s = await scenario("valid", false), result = await s.complete(); expect(result.ok).toBe(true);
  expect((await db.getPool().query("SELECT value FROM ceph_measurements WHERE analysis_id=$1 AND code='ANB'", [s.id])).rows[0].value).not.toBe(99);
});
it("must not present a retained measurement as approved when current geometry cannot compute it", async () => {
  const s = await scenario("degenerate", true), result = await s.complete();
  const row = (await db.getPool().query("SELECT a.status,m.value FROM ceph_analyses a JOIN ceph_measurements m ON m.analysis_id=a.id AND m.code='ANB' WHERE a.id=$1", [s.id])).rows[0];
  expect({ ok: result.ok, status: row.status, storedANB: row.value, currentANB: result.measurements?.find(m => m.code === "ANB")?.value ?? null }).not.toEqual({ ok: true, status: "completed", storedANB: 99, currentANB: null });
});
