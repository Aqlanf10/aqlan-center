/**
 * M2 slices 101–105: Final 50 canonical staff routes on real PostgreSQL 18.
 * Verifies Owner Money Visibility Rule (6615124926) across users, material rates,
 * settings history, audit log, executive KPIs and daily-clinic closing report,
 * plus canonical messaging, display announcements, saved reports, and guarded legacy
 * inventory/account writers. Synthetic data only.
 */
vi.mock("server-only", () => ({}));
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { VerifiedDurableSession } from "../../lib/staff-durable-session";
import { assertRealPostgresUrl, stubPostgresEnv } from "./_setup";
import {
  openCanonicalInventoryDatabase,
  type CanonicalInventoryDatabase,
} from "./_canonical-inventory-fixture";

let activeEnvelope:
  | { kind: "canonical"; handle: VerifiedDurableSession }
  | { kind: "denied" } = { kind: "denied" };
vi.mock("../../lib/staff-session-admission", () => ({
  selectRequestStaffEnvelope: async () => activeEnvelope,
}));

assertRealPostgresUrl();
stubPostgresEnv();
vi.stubEnv("SESSION_SECRET", "synthetic-canonical-m2-final50-secret-101-105");

const db = await import("../../lib/db");
const settingsUsers = await import("../../lib/canonical-settings-users");
const reportsAuditExec = await import("../../lib/canonical-reports-audit-executive");
const messagesMod = await import("../../lib/canonical-messages");
const messageAttachments = await import("../../lib/canonical-message-attachment");
const legacyAttachments = await import("../../lib/legacy-message-attachment");
const inventoryMod = await import("../../lib/canonical-inventory-remaining");

const ACCOUNTS = {
  owner: { username: "SYN-F50-OWNER", role: "admin" },
  settingsOps: {
    username: "SYN-F50-OPS",
    role: "reception",
    patientScope: "all",
    grants: {
      "settings.view": true,
      "settings.operational.edit": true,
      "messages.use": true,
      "reports.operational.view": true,
      "inventory.references.view": true,
      "inventory.items.create": true,
    },
  },
  costViewer: {
    username: "SYN-F50-COST",
    role: "accountant",
    grants: {
      "settings.view": true,
      "finance.cost-prices.view": true,
      "reports.financial.view": true,
    },
  },
  profitScoped: {
    username: "SYN-F50-PROFIT-ALL", role:"accountant", patientScope:"all", appointmentScope:"all",
    grants: {"reports.financial.view":true,"finance.profits.view":true}
  },
  profitNoScope: {
    username: "SYN-F50-PROFIT-NOSCOPE", role:"accountant",patientScope:"all",appointmentScope:"none",
    grants: {"reports.financial.view":true,"finance.profits.view":true}
  },
  auditorNoMoney: {
    username: "SYN-F50-AUD",
    role: "admin",
    grants: {
      "audit.view": true,
      "staff.view": true,
      "staff.profile.edit": true,
    },
  },
  ownCommissionDoctor: {
    username: "SYN-F50-DOC",
    role: "doctor",
    doctor: true,
    patientScope: "own",
    grants: {
      "finance.commissions.view-own": true,
      "messages.use": true,
      "reports.operational.view": true,
    },
  },
} as const;

type Key = keyof typeof ACCOUNTS;
let fx: CanonicalInventoryDatabase<Key>;

async function asHandle(key: Key): Promise<VerifiedDurableSession> {
  return fx.session(key);
}

async function asActor<T>(key: Key, fn: () => Promise<T>): Promise<T> {
  activeEnvelope = { kind: "canonical", handle: await fx.session(key) };
  try {
    return await fn();
  } finally {
    activeEnvelope = { kind: "denied" };
  }
}

beforeAll(async () => {
  fx = await openCanonicalInventoryDatabase(db, ACCOUNTS, "owner");
  // Seed a finance setting audit row and a monetary audit row with synthetic values
  await fx.pool.query(
    `INSERT INTO audit_log (action, entity, entity_id, actor, actor_role, summary, details)
     VALUES
       ('clinic_settings.update', 'clinic_setting', 'finance.rate.USD', 'SYN-F50-OWNER', 'admin', 'تعديل سعر الصرف',
        '{"المفتاح":"finance.rate.USD","الفئة":"finance","قبل":"530","بعد":"545"}'::jsonb),
       ('expense.create', 'expense', '901', 'SYN-F50-OWNER', 'admin', 'سند مصروف اصطناعي',
        '{"المبلغ":77500,"البيان":"SYN قرطاسية"}'::jsonb)`,
  );
  // Seed a synthetic commission_config on ownCommissionDoctor's user row
  await fx.pool.query(
    `UPDATE users SET commission_config = '{"defaultPercent":35}' WHERE username = 'SYN-F50-DOC'`,
  );
}, 180_000);

afterAll(async () => {
  await fx?.close();
}, 60_000);

describe("M2 Slices 101–105 — Real PostgreSQL 18 canonical verification", () => {
  it("enforces finance.cost-prices.view on GET /api/settings/material-rates and allows operational rate updates", async () => {
    const opsHandle = await asHandle("settingsOps");
    const denied = await settingsUsers.canonicalMaterialRatesGet(opsHandle);
    expect(denied.status).toBe(403);

    const written = await settingsUsers.canonicalMaterialRatesPost(
      new Request("http://localhost/api/settings/material-rates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "ortho", rate: 7.5 }),
      }),
      opsHandle,
    );
    expect(written.status).toBe(200);

    const costHandle = await asHandle("costViewer");
    const allowed = await settingsUsers.canonicalMaterialRatesGet(costHandle);
    expect(allowed.status).toBe(200);
    const body = await allowed.json();
    expect(body.rates.some((r: { category: string; rateBp: number }) => r.category === "ortho" && r.rateBp === 750)).toBe(true);
  });

  it("manages display announcements with pure read-only GET and atomic audited writes", async () => {
    const opsHandle = await asHandle("settingsOps");
    const created = await settingsUsers.canonicalDisplayAnnouncementsPost(
      new Request("http://localhost/api/settings/display/announcements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "SYN ترحيب", body: "أهلًا بكم في العيادة" }),
      }),
      opsHandle,
    );
    expect(created.status).toBe(201);
    const { announcement } = await created.json();

    const listed = await settingsUsers.canonicalDisplayAnnouncementsGet(opsHandle);
    expect(listed.status).toBe(200);
    const listBody = await listed.json();
    expect(listBody.announcements.some((a: { id: number }) => a.id === announcement.id)).toBe(true);

    const removed = await settingsUsers.canonicalDisplayAnnouncementsIdDelete(
      String(announcement.id),
      opsHandle,
    );
    expect(removed.status).toBe(200);
  });

  it("omits finance setting values in settings/history and money keys in /api/audit when financial grants are absent (rule 6615124926)", async () => {
    const audHandle = await asHandle("auditorNoMoney");
    const histRes = await settingsUsers.canonicalSettingsHistoryGet(
      new Request("http://localhost/api/settings/history?key=finance.rate.USD"),
      audHandle,
    );
    expect(histRes.status).toBe(200);
    const histRows = await histRes.json();
    expect(histRows.length).toBeGreaterThanOrEqual(1);
    expect(histRows[0]).not.toHaveProperty("before");
    expect(histRows[0]).not.toHaveProperty("after");
    expect(JSON.stringify(histRows[0])).not.toContain("545");

    const auditRes = await reportsAuditExec.canonicalAuditGet(
      new Request("http://localhost/api/audit?action=expense.create"),
      audHandle,
    );
    expect(auditRes.status).toBe(200);
    const auditBody = await auditRes.json();
    expect(auditBody.entries.length).toBeGreaterThanOrEqual(1);
    expect(auditBody.entries[0].details).not.toHaveProperty("المبلغ");
    expect(JSON.stringify(auditBody.entries[0].details)).not.toContain("77500");

    const ownerAudit = await reportsAuditExec.canonicalAuditGet(
      new Request("http://localhost/api/audit?action=expense.create"),
      await asHandle("owner"),
    );
    const ownerAuditBody = await ownerAudit.json();
    expect(ownerAuditBody.entries[0].details["المبلغ"]).toBe(77500);
  });

  it("projects commissionConfig on GET /api/users, refuses ready-state POST /api/users with 409, and updates displayName via CAS on PATCH /api/users/[id]", async () => {
    const audHandle = await asHandle("auditorNoMoney");
    const ownerHandle = await asHandle("owner");

    const audList = await (await settingsUsers.canonicalUsersGet(audHandle)).json();
    const docForAud = audList.find((u: { username: string }) => u.username === "SYN-F50-DOC");
    expect(docForAud).toBeTruthy();
    expect(docForAud).not.toHaveProperty("commissionConfig");
    expect(docForAud).not.toHaveProperty("permissions");
    expect(docForAud.version).toMatch(/^[0-9a-f]{64}$/);

    const ownerList = await (await settingsUsers.canonicalUsersGet(ownerHandle)).json();
    const docForOwner = ownerList.find((u: { username: string }) => u.username === "SYN-F50-DOC");
    expect(docForOwner.commissionConfig).toMatchObject({ defaultPercent: 35 });

    // POST /api/users: 403 without staff.accounts.create, 409 ready_account_create_requires_b2 for owner
    const postPayload = {
      username: "syn_new_staff",
      displayName: "SYN موظف جديد",
      password: "Password#1234",
      role: "reception",
    };
    const deniedCreate = await settingsUsers.canonicalUsersPost(
      new Request("http://localhost/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(postPayload),
      }),
      audHandle,
    );
    expect(deniedCreate.status).toBe(403);

    const heldCreate = await settingsUsers.canonicalUsersPost(
      new Request("http://localhost/api/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(postPayload),
      }),
      ownerHandle,
    );
    expect(heldCreate.status).toBe(409);
    expect((await heldCreate.json()).code).toBe("ready_account_create_requires_b2");

    // PATCH /api/users/[id] with expectedVersion CAS: delegate without target's grants refused 403; owner succeeds 200
    const deniedPatch = await settingsUsers.canonicalUsersIdPatch(
      new Request(`http://localhost/api/users/${docForOwner.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: docForOwner.version,
          displayName: "SYN تعديل مرفوض",
        }),
      }),
      String(docForOwner.id),
      audHandle,
    );
    expect(deniedPatch.status).toBe(403);

    const patched = await settingsUsers.canonicalUsersIdPatch(
      new Request(`http://localhost/api/users/${docForOwner.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedVersion: docForOwner.version,
          displayName: "SYN طبيب محدّث",
        }),
      }),
      String(docForOwner.id),
      ownerHandle,
    );
    expect(patched.status).toBe(200);
    const patchedBody = await patched.json();
    expect(patchedBody.displayName).toBe("SYN طبيب محدّث");
  });

  it("projects executive KPIs and daily-clinic closing report strictly by financial grants", async () => {
    const docHandle = await asHandle("ownCommissionDoctor");
    const opsHandle = await asHandle("settingsOps");
    const ownerHandle = await asHandle("owner");

    // ownCommissionDoctor sees operational + occupancy + ownCommission, never clinic-wide billing/expenses/payables
    const execDoc = await reportsAuditExec.canonicalExecutiveGet(
      new Request("http://localhost/api/executive"),
      docHandle,
    );
    expect(execDoc.status).toBe(200);
    const execDocBody = await execDoc.json();
    expect(execDocBody).toHaveProperty("operational");
    expect(execDocBody).toHaveProperty("ownCommission");
    expect(execDocBody).not.toHaveProperty("billingByCurrency");
    expect(execDocBody).not.toHaveProperty("expensesByCurrency");
    expect(execDocBody).not.toHaveProperty("payableByCurrency");

    const cost = await reportsAuditExec.canonicalExecutiveGet(new Request("http://localhost/api/executive"), await asHandle("costViewer"));
    expect(cost.status).toBe(200);
    const partial=await cost.json();
    expect(partial.cashReceiptsByCurrency).toEqual(expect.any(Array));
    expect(partial).not.toHaveProperty("cashMovements");
    expect(partial).not.toHaveProperty("expensesByCurrency");
    expect(partial).not.toHaveProperty("parties");
    const scoped = await asHandle("profitScoped"), noScope = await asHandle("profitNoScope");
    expect((await reportsAuditExec.canonicalExecutivePulseGet(new Request("http://localhost/api/executive/pulse?view=day"),scoped)).status).toBe(200);
    expect((await reportsAuditExec.canonicalExecutivePulseGet(new Request("http://localhost/api/executive/pulse?view=tasks"),scoped)).status).toBe(403);
    expect((await reportsAuditExec.canonicalExecutivePulseGet(new Request("http://localhost/api/executive/pulse?view=day"),noScope)).status).toBe(403);
    expect((await reportsAuditExec.canonicalExecutiveOperationsGet(new Request("http://localhost/api/executive/operations?lane=reception"),scoped)).status).toBe(200);
    expect((await reportsAuditExec.canonicalExecutiveOperationsGet(new Request("http://localhost/api/executive/operations?lane=doctor"),scoped)).status).toBe(403);
    expect((await reportsAuditExec.canonicalExecutiveOperationsGet(new Request("http://localhost/api/executive/operations?lane=reception"),noScope)).status).toBe(403);

    // settingsOps (patientScope all, reports.operational.view without reports.financial.view) sees operational daily-clinic only
    const dailyOps = await reportsAuditExec.canonicalDailyClinicReportGet(
      new Request("http://localhost/api/reports/daily-clinic?date=2026-12-01"),
      opsHandle,
    );
    expect(dailyOps.status).toBe(200);
    const dailyOpsBody = await dailyOps.json();
    expect(dailyOpsBody).toHaveProperty("attendees");
    expect(dailyOpsBody).not.toHaveProperty("invoices");
    expect(dailyOpsBody).not.toHaveProperty("receipts");
    expect(dailyOpsBody).not.toHaveProperty("expenses");

    // ownCommissionDoctor (patientScope own) is refused clinic-wide daily-clinic report (403)
    const dailyDoc = await reportsAuditExec.canonicalDailyClinicReportGet(
      new Request("http://localhost/api/reports/daily-clinic?date=2026-12-01"),
      docHandle,
    );
    expect(dailyDoc.status).toBe(403);

    // Owner sees full daily-clinic report including invoices and expenses
    const dailyOwner = await reportsAuditExec.canonicalDailyClinicReportGet(
      new Request("http://localhost/api/reports/daily-clinic?date=2026-12-01"),
      ownerHandle,
    );
    expect(dailyOwner.status).toBe(200);
    const dailyOwnerBody = await dailyOwner.json();
    expect(dailyOwnerBody).toHaveProperty("invoices");
    expect(dailyOwnerBody).toHaveProperty("expenses");
  });

  it("never returns operational financial fields, even when a reception report requests monetary filters", async () => {
    const base = "http://localhost/api/reports?report=visits&preset=custom&from=2026-12-01&to=2026-12-31";
    const owner = await reportsAuditExec.canonicalUnifiedReportsGet(new Request(base), await asHandle("owner"));
    expect(owner.status).toBe(200);
    const ownerBody = await owner.json();
    expect(ownerBody.result.columns.map((c: { key: string }) => c.key)).toContain("invoiceText");
    const ops = await reportsAuditExec.canonicalUnifiedReportsGet(new Request(base + "&currency=USD&debtStatus=overdue&receivedBy=SYN-HIDDEN"), await asHandle("settingsOps"));
    expect(ops.status).toBe(200);
    const result = (await ops.json()).result;
    expect(result.columns.map((c: { key: string }) => c.key)).toContain("patientName");
    expect(result.columns.map((c: { key: string }) => c.key)).not.toContain("invoiceText");
    expect(result.columns.map((c: { key: string }) => c.key)).not.toContain("collection");
    expect(result.kpis.map((k: { key: string }) => k.key)).not.toContain("invoiced");
    expect(JSON.stringify(result)).not.toContain("SYN-HIDDEN");
    expect(result).not.toHaveProperty("sections");
    const denied = await reportsAuditExec.canonicalUnifiedReportsGet(new Request(base.replace("report=visits","report=appointments")), await asHandle("settingsOps"));
    expect(denied.status).toBe(403); // patient-all is not appointment-all.
    const scoped = await reportsAuditExec.canonicalUnifiedReportsGet(new Request(base), await asHandle("ownCommissionDoctor"));
    expect(scoped.status).toBe(403);
  });

  it("requires attachment participation, current messages grant and patient scope; deleted bytes never leave the server", async () => {
    const sender = fx.ids.settingsOps, recipient = fx.ids.ownCommissionDoctor;
    const file = await fx.pool.query<{ id: number }>(`INSERT INTO messages(sender_type,sender_user_id,recipient_type,recipient_user_id,kind,file_name,file_mime,file_size,file_data)
      VALUES('user',$1,'user',$2,'file','SYN.pdf','application/pdf',5,'JVBERi0=') RETURNING id`, [sender, recipient]);
    const id = file.rows[0].id;
    const mine = await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("settingsOps"), id, "file");
    expect(mine.status).toBe(200);
    expect(mine.headers.get("cache-control")).toBe("private, no-store");
    expect(await mine.text()).toBe("%PDF-");
    expect(await legacyAttachments.messageAttachmentMetadata(id, "file")).toMatchObject({senderUserId: sender,recipientUserId: recipient});
    expect(await legacyAttachments.admittedFileMessagePayload(id)).toMatchObject({data:"JVBERi0="});
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("ownCommissionDoctor"), id, "file")).status).toBe(200);
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("owner"), id, "file")).status).toBe(404);
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("costViewer"), id, "file")).status).toBe(403);
    const patient = await fx.pool.query<{ id: number }>(`INSERT INTO patients(patient_number,full_name) VALUES('SYN-MSG-P','SYN attachment patient') RETURNING id`);
    const voice = await fx.pool.query<{ id: number }>(`INSERT INTO messages(sender_type,sender_patient_id,recipient_type,kind,voice_mime,voice_data,voice_ms)
      VALUES('patient',$1,'staff_all','voice','audio/webm','YWJjZA==',1000) RETURNING id`, [patient.rows[0].id]);
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("settingsOps"), voice.rows[0].id, "voice")).status).toBe(200);
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("ownCommissionDoctor"), voice.rows[0].id, "voice")).status).toBe(404);
    await fx.pool.query("UPDATE messages SET deleted_at=NOW() WHERE id=$1", [id]);
    expect(await legacyAttachments.messageAttachmentMetadata(id, "file")).toBeNull();
    expect(await legacyAttachments.admittedFileMessagePayload(id)).toBeNull();
    expect((await messageAttachments.canonicalMessageAttachmentResponse(await asHandle("settingsOps"), id, "file")).status).toBe(404);
    const thread = await asActor("settingsOps", () => messagesMod.canonicalMessagesGet(new Request(`http://localhost/api/messages?withUser=${recipient}`)));
    expect(thread?.status).toBe(200);
    expect((await thread!.json()).messages.find((entry: { id: number }) => entry.id === id)).toMatchObject({ fileName: null, fileMime: null, fileSize: null, body: null });
  });

  it("supports canonical colleague messaging, saved reports ownership, and guarded legacy inventory item creation", async () => {
    const ownerList = await (
      await settingsUsers.canonicalUsersGet(await asHandle("owner"))
    ).json();
    const docUser = ownerList.find((u: { username: string }) => u.username === "SYN-F50-DOC");

    // Colleague direct message under messages.use
    const msgRes = await asActor("settingsOps", () =>
      messagesMod.canonicalMessagesPost(
        new Request("http://localhost/api/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ to: { type: "user", id: docUser.id }, body: "SYN رسالة داخلية" }),
        }),
      ),
    );
    expect(msgRes?.status).toBe(201);

    // Saved report: non-owner cannot share (`isShared: true` -> 403), can save private operational report (`201`)
    const opsHandle = await asHandle("settingsOps");
    const shareDenied = await reportsAuditExec.canonicalSavedReportsPost(
      new Request("http://localhost/api/reports/saved", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "SYN تقرير مشترك مرفوض",
          reportId: "visits",
          sectionId: "operational",
          queryString: "report=visits&preset=today",
          isShared: true,
        }),
      }),
      opsHandle,
    );
    expect(shareDenied.status).toBe(403);

    const savedOk = await reportsAuditExec.canonicalSavedReportsPost(
      new Request("http://localhost/api/reports/saved", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "SYN تقريري الخاص",
          reportId: "visits",
          sectionId: "operational",
          queryString: "report=visits&preset=today",
        }),
      }),
      opsHandle,
    );
    expect(savedOk.status).toBe(201);

    // Inventory GET works (200) and legacy POST /api/inventory refuses 409 after proving inventory.items.create
    const invGet = await asActor("settingsOps", () => inventoryMod.canonicalInventoryGet());
    expect(invGet?.status).toBe(200);

    const invPost = await asActor("settingsOps", () =>
      inventoryMod.canonicalInventoryPost(
        new Request("http://localhost/api/inventory", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "SYN قفازات" }),
        }),
      ),
    );
    expect(invPost?.status).toBe(409);
  });
});
