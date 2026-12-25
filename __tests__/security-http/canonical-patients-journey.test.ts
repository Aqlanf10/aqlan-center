/**
 * M2 slices 1 and 1b — canonical patient list and creation, built application, owned
 * database and server.
 *
 * UI → HTTP → DB with password logins: the patient scope filters rows, current grants
 * decide the projected column groups, refusals carry an Arabic `message`, the screen
 * shows only what the server projected, and no request runs DDL. Synthetic data only.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ARABIC = /[؀-ۿ]/;
const ACCOUNTS = {
  owner: { username: "canon-p-owner", role: "admin", display: "المالك التجريبي" },
  doctor: { username: "canon-p-doctor", role: "doctor", display: "طبيب تقويم تجريبي", doctor: true, patientScope: "own", grants: { "clinical.plans.view": true } },
  other: { username: "canon-p-other", role: "doctor", display: "طبيب آخر تجريبي", doctor: true, patientScope: "own", grants: { "clinical.plans.view": true } },
  cashier: { username: "canon-p-cashier", role: "cashier", display: "أمين صندوق تجريبي", patientScope: "all", grants: { "finance.patient-ledger.view": true } },
  reception: { username: "canon-p-reception", role: "reception", display: "استقبال تجريبي", patientScope: "all" },
  noScope: { username: "canon-p-noscope", role: "admin", display: "حساب بلا نطاق", grants: { "clinical.plans.view": true, "finance.patient-ledger.view": true } },
  prescriber: { username: "canon-p-author", role: "doctor", doctor: true, display: "طبيب مرتبط", patientScope: "all",
    grants: { "clinical.visits.document": true, "clinical.prescriptions.write": true } },
  collector: { username: "canon-p-collector", role: "reception", display: "الاستقبال والتحصيل", patientScope: "all", appointmentScope: "all",
    grants: { "appointments.create": true, "visits.manage": true, "finance.patient-ledger.view": true, "finance.payments.collect": true } },
  creator: { username: "canon-p-creator", role: "reception", display: "استقبال ينشئ الملفات", patientScope: "all", grants: { "patients.create": true } },
  limitedQueue: { username: "canon-p-limited", role: "doctor", display: "طبيب بنطاق محدود", doctor: true,
    patientScope: "own", grants: { "visits.manage": true, "clinical.visits.document": true } },
  deskQueue: { username: "canon-p-desk", role: "reception", display: "منسقة الانتظار", patientScope: "all",
    grants: { "visits.manage": true, "patients.operational-summary.view": true } },
  workspaceAssistant: { username: "canon-ui-assistant", role: "assistant", display: "مساعد تجريبي", patientScope: "all", grants: { "clinical.xrays.view": true } },
  workspaceCashier: { username: "canon-ui-cashier", role: "cashier", display: "كاشير تجريبي", patientScope: "all", grants: { "finance.patient-ledger.view": true } },
  workspaceAccountant: { username: "canon-ui-accountant", role: "accountant", display: "محاسب تجريبي", patientScope: "all" },
  workspaceManager: { username: "canon-ui-manager", role: "admin", display: "مدير تجريبي غير مالك", patientScope: "all" },
  creatorOwn: { username: "canon-p-creator-own", role: "doctor", display: "طبيب ينشئ الملفات", doctor: true, patientScope: "own", grants: { "patients.create": true } },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 5, accounts: ACCOUNTS, ownerKey: "owner",
    async seed(db, _ids, parties) {
      const insert = (number: string, name: string, doctor: number | null, alert: string | null) =>
        db.query("INSERT INTO patients(patient_number,full_name,phone,primary_doctor_id,medical_alert) VALUES($1,$2,'0500000000',$3,$4) RETURNING id", [number, name, doctor, alert]);
      await insert("SYN-J-1", "مريض تجريبي أول", parties.doctor!, "حساسية بنسلين تجريبية");
      await insert("SYN-J-2", "مريض تجريبي ثانٍ", parties.other!, null);
      const { rows: [third] } = await insert("SYN-J-3", "مريض تجريبي ثالث", null, null);
      await db.query("INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,status,created_by) VALUES('SYN-J-INV',$1,5000,0,'YER','open','synthetic')", [third.id]);
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("HTTP: own scope sees only the linked clinician's patients; all scope sees every patient, identity only", async () => {
  const doctor = await journey.login("doctor");
  expect(doctor.status).toBe(200);
  const search = await journey.api(`/api/patients?q=${encodeURIComponent("مريض تجريبي")}`, doctor.cookie);
  expect(search.status).toBe(200);
  expect(search.headers.get("cache-control")).toMatch(/no-store/);
  const found = await search.json() as { fullName: string; medicalAlert?: string }[];
  expect(found.map(row => row.fullName)).toEqual(["مريض تجريبي أول"]);
  expect(found[0].medicalAlert).toContain("حساسية");
  const page = await (await journey.api("/api/patients?page=0&filter=all&sort=name", doctor.cookie)).json();
  expect(page).toMatchObject({ total: 1, projection: { care: true, operational: true, schedule: false, balances: false } });
  expect(page.rows[0]).not.toHaveProperty("balances");

  const reception = await journey.login("reception");
  const all = await (await journey.api("/api/patients?page=0&filter=all&sort=name", reception.cookie)).json();
  expect(all).toMatchObject({ total: 3, projection: { care: false, operational: false, schedule: false, balances: false } });
  for (const row of all.rows) expect(Object.keys(row).sort()).toEqual(["age", "fullName", "gender", "id", "patientNumber", "phone"]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: refusals are bounded, Arabic and never fall back to the legacy session", async () => {
  const noScope = await journey.login("noScope");
  const refused = await journey.api("/api/patients?q=SYN", noScope.cookie);
  expect(refused.status).toBe(403);
  const body = await refused.json();
  expect(body).toMatchObject({ code: "STAFF_OPERATION_RECORD_SCOPE_DENIED" });
  expect(body.message).toMatch(ARABIC);

  const reception = await journey.login("reception");
  const debt = await journey.api("/api/patients?page=0&filter=debt", reception.cookie);
  expect(debt.status).toBe(403);
  const debtBody = await debt.json();
  expect(debtBody.code).toBe("patient_filter_not_granted");
  expect(debtBody.message).toMatch(ARABIC);

  const forged = await journey.api("/api/patients?q=SYN", `${reception.cookie.slice(0, -2)}xx`);
  expect(forged.status).toBe(401);
  expect((await forged.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: the doctor opens the patient list from the shell and sees exactly the projected rows", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) apiCalls.push(path);
  });
  const failures: string[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`);
  });
  await journey.browserLogin(page, "doctor");
  // The login page's anonymous auth/me probe is not part of the journey.
  apiCalls.length = 0; failures.length = 0;
  await page.getByRole("link", { name: "المرضى" }).first().click();
  await page.waitForURL(/\/patients$/);
  await page.getByText("مريض تجريبي أول").waitFor();
  await page.getByText("⚠ حساسية بنسلين تجريبية").waitFor();
  expect(await page.getByText("مريض تجريبي ثانٍ").count()).toBe(0);
  // Only the permitted filters and profile link, with no create form.
  expect(await page.getByRole("button", { name: "تنبيه طبي" }).count()).toBe(1);
  expect(await page.getByRole("button", { name: "عليهم مبالغ" }).count()).toBe(0);
  expect(await page.getByRole("button", { name: "+ مريض جديد" }).count()).toBe(0);
  expect(await page.locator('a[href^="/patients/"]').count()).toBe(1);
  // Searching narrows within the same scope.
  await page.getByLabel("بحث عن مريض").fill("SYN-J-2");
  await page.getByText("لا توجد نتائج مطابقة لخيارات البحث أو الفلتر.").waitFor();
  expect(new Set(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path)))).toEqual(new Set(["/api/patients"]));
  expect(failures).toEqual([]);
  await context.close();
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: an account without patient scope never sees the list entry and gets the workspace notice", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  await journey.browserLogin(page, "noScope");
  expect(await page.getByRole("link", { name: "المرضى" }).count()).toBe(0);
  await page.goto(`${journey.baseUrl}/patients`);
  await page.getByTestId("canonical-workspace").waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await context.close();
});

it("HTTP: creation needs patients.create, refuses the not-yet-canonical previous balance, and discloses duplicates by scope", async () => {
  const reception = await journey.login("reception");
  const denied = await journey.api("/api/patients", reception.cookie, { method: "POST", body: JSON.stringify({ fullName: "مريض مرفوض تجريبي" }) });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);

  const creator = await journey.login("creator");
  const opening = await journey.api("/api/patients", creator.cookie, { method: "POST", body: JSON.stringify({ fullName: "مريض برصيد تجريبي", openingBalance: { amount: "1000", currency: "YER", asOfDate: "2026-10-01" } }) });
  expect(opening.status).toBe(409);
  const openingBody = await opening.json();
  expect(openingBody.code).toBe("opening_balance_not_canonical");
  expect(openingBody.message).toMatch(ARABIC);

  const invalid = await journey.api("/api/patients", creator.cookie, { method: "POST", body: JSON.stringify({ fullName: "" }) });
  expect(invalid.status).toBe(400);
  expect((await invalid.json()).message).toMatch(ARABIC);

  const duplicateAll = await journey.api("/api/patients", creator.cookie, { method: "POST", body: JSON.stringify({ fullName: "شخص آخر تجريبي", phone: "0500000000" }) });
  expect(duplicateAll.status).toBe(409);
  const allBody = await duplicateAll.json();
  expect(allBody.disclosed).toBe(true);
  expect(allBody.duplicates.length).toBeGreaterThan(0);

  const creatorOwn = await journey.login("creatorOwn");
  const duplicateOwn = await journey.api("/api/patients", creatorOwn.cookie, { method: "POST", body: JSON.stringify({ fullName: "شخص آخر تجريبي", phone: "0500000000" }) });
  expect(duplicateOwn.status).toBe(409);
  const ownBody = await duplicateOwn.json();
  expect(ownBody).toMatchObject({ disclosed: false, duplicates: [] });
  expect(ownBody.message).toMatch(ARABIC);
  const { rows } = await journey.db.query("SELECT count(*)::int AS n FROM patients WHERE full_name='شخص آخر تجريبي'");
  expect(rows[0].n).toBe(0);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: a reception account creates a patient, opens each created file and confirms a duplicate warning", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const failures: string[] = [];
  await journey.browserLogin(page, "creator");
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400 && !(path === "/api/patients" && response.status() === 409)) failures.push(`${response.status()} ${path}`);
  });
  await page.getByRole("link", { name: "المرضى" }).first().click();
  await page.waitForURL(/\/patients$/);
  await page.getByRole("button", { name: "+ مريض جديد" }).click();
  // The previous-balance and family-link steps are not canonical yet and are not offered.
  expect(await page.getByText("مريض سابق: لديه مبلغ متبقٍ").count()).toBe(0);
  await page.getByLabel("الاسم الكامل").fill("مريضة جديدة تجريبية");
  await page.getByLabel("رقم الجوال").fill("0577777777");
  await page.getByRole("button", { name: "احفظ وافتح الملف", exact: true }).click();
  await page.waitForURL(/\/patients\/\d+$/);
  await page.getByTestId("canonical-patient-profile").getByText("مريضة جديدة تجريبية", { exact: true }).first().waitFor();
  const created0 = await journey.db.query("SELECT id FROM patients WHERE full_name=$1", ["مريضة جديدة تجريبية"]);
  expect(created0.rows).toEqual([{ id: Number(new URL(page.url()).pathname.split("/").pop()) }]);
  await page.goBack();
  await page.waitForURL(/\/patients$/);
  await page.getByText("مريضة جديدة تجريبية", { exact: true }).first().waitFor();

  if (await page.getByLabel("الاسم الكامل").count() > 0) await page.getByRole("button", { name: "إغلاق", exact: true }).click();
  // Same phone again: the warning names the existing file (all-patient scope); confirm creates.
  await page.getByRole("button", { name: "+ مريض جديد" }).click();
  await page.getByLabel("الاسم الكامل").fill("مريضة ثانية تجريبية");
  await page.getByLabel("رقم الجوال").fill("0577777777");
  await page.getByRole("button", { name: "احفظ وافتح الملف", exact: true }).click();
  const warning = page.locator("form").filter({ has: page.getByRole("button", { name: "ليس أحدهم — أضف مريضًا جديدًا" }) });
  await warning.getByText("مريضة جديدة تجريبية").waitFor();
  expect(await warning.locator("a").count()).toBe(0);
  await warning.getByRole("button", { name: "ليس أحدهم — أضف مريضًا جديدًا" }).click();
  await page.waitForURL(/\/patients\/\d+$/);
  await page.getByTestId("canonical-patient-profile").getByText("مريضة ثانية تجريبية", { exact: true }).first().waitFor();
  const created1 = await journey.db.query("SELECT id FROM patients WHERE full_name=$1", ["مريضة ثانية تجريبية"]);
  expect(created1.rows).toEqual([{ id: Number(new URL(page.url()).pathname.split("/").pop()) }]);
  await page.goBack();
  await page.waitForURL(/\/patients$/);
  await page.getByText("مريضة ثانية تجريبية", { exact: true }).first().waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(failures).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT actor, details->>'تأكيد_رغم_التكرار' AS confirmed FROM audit_log WHERE action='patient.create' ORDER BY id");
  expect(rows).toEqual([{ actor: ACCOUNTS.creator.username, confirmed: "false" }, { actor: ACCOUNTS.creator.username, confirmed: "true" }]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: one patient's file is admitted by scope; outside and missing read the same", async () => {
  const { rows } = await journey.db.query<{ id: number; patient_number: string }>("SELECT id, patient_number FROM patients WHERE patient_number IN ('SYN-J-1','SYN-J-2') ORDER BY patient_number");
  const [own, other] = rows;
  const doctor = await journey.login("doctor");
  const file = await journey.api(`/api/patients/${own.id}`, doctor.cookie);
  expect(file.status).toBe(200);
  expect(file.headers.get("cache-control")).toMatch(/no-store/);
  const body = await file.json();
  expect(body.patient).toMatchObject({ fullName: "مريض تجريبي أول", medicalAlert: "حساسية بنسلين تجريبية" });
  expect(body.projection).toMatchObject({ care: true, appointments: "none" });
  expect(body).not.toHaveProperty("appointments");
  const outside = await journey.api(`/api/patients/${other.id}`, doctor.cookie);
  const missing = await journey.api("/api/patients/987654", doctor.cookie);
  expect([outside.status, missing.status]).toEqual([404, 404]);
  const [outsideBody, missingBody] = [await outside.json(), await missing.json()];
  expect(outsideBody).toEqual(missingBody);
  expect(outsideBody.message).toMatch(ARABIC);
  const reception = await journey.login("reception");
  const identityOnly = await (await journey.api(`/api/patients/${own.id}`, reception.cookie)).json();
  expect(identityOnly.patient).not.toHaveProperty("medicalAlert");
  expect(identityOnly).not.toHaveProperty("visits");
  const projection = await journey.api(`/api/patients/${own.id}?projection=appointments`, doctor.cookie);
  expect(projection.status).toBe(409);
  expect((await projection.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: the doctor opens a patient's file from the list; only the canonical file read is called", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  await journey.browserLogin(page, "doctor");
  const apiCalls: string[] = [];
  const failures: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  page.on("response", response => { const path = new URL(response.url()).pathname; if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`); });
  await page.getByRole("link", { name: "المرضى" }).first().click();
  await page.getByText("مريض تجريبي أول").first().click();
  await page.waitForURL(/\/patients\/\d+$/);
  const profile = page.getByTestId("canonical-patient-profile");
  await profile.getByRole("heading", { name: "مريض تجريبي أول" }).waitFor();
  await profile.getByText("⚠ حساسية بنسلين تجريبية").waitFor();
  await profile.getByRole("heading", { name: "الزيارات الأخيرة" }).waitFor();
  expect(await profile.getByRole("heading", { name: /المواعيد/ }).count()).toBe(0);
  await profile.getByRole("heading", { name: "التاريخ الطبي والعلامات الحيوية" }).waitFor();
  await profile.getByRole("heading", { name: "موافقات التواصل" }).waitFor();
  await profile.getByText("لا أحداث ضمن ما تملك عرضه.").or(profile.locator("ol li").first()).waitFor();
  expect(apiCalls.some(path => /\/problems$|\/referrals$|\/ledger$|\/documents$/.test(path))).toBe(false);
  await profile.getByTestId("patient-tab-treatment").click();
  await profile.getByTestId("patient-treatment-section").selectOption("cases");
  await profile.getByRole("heading", { name: "قائمة المشاكل" }).waitFor();
  await profile.getByTestId("patient-treatment-section").selectOption("referrals");
  await profile.getByRole("heading", { name: "الإحالات" }).waitFor();
  await expect.poll(() => apiCalls.some(path => /\/referrals$/.test(path))).toBe(true);
  expect(new Set(apiCalls.filter(path => !/^\/api\/auth\/me$/.test(path)).map(path => path.replace(/\/\d+(\/|$)/, "/:id$1"))))
    .toEqual(new Set(["/api/patients", "/api/patients/:id", "/api/patients/:id/medical-history", "/api/patients/:id/problems",
      "/api/patients/:id/referrals", "/api/patients/:id/contact", "/api/patients/:id/timeline",
      // The planned sessions (M2 slice 22) come from the canonical workflow summary.
      "/api/patients/:id/workflow",
      // The family panel (M2 slice 72): members inside the scope, no money without the ledger grant.
      "/api/patients/:id/family"]));
  expect(failures).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // A file outside the scope shows the bounded Arabic refusal, not the legacy file.
  const { rows: [other] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-2'");
  await page.goto(`${journey.baseUrl}/patients/${other.id}`);
  await page.getByRole("alert").filter({ hasText: "لا يوجد مريض بهذا الرقم ضمن مرضاك" }).waitFor();
  await context.close();
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: without a clinical grant the file never calls clinical reads; the timeline shows only allowed groups", async () => {
  const { rows: [own] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  const page = await context.newPage();
  await journey.browserLogin(page, "reception");
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await page.goto(`${journey.baseUrl}/patients/${own.id}`);
  const profile = page.getByTestId("canonical-patient-profile");
  await profile.getByRole("heading", { name: "الخط الزمني" }).waitFor();
  await profile.getByText("لا أحداث ضمن ما تملك عرضه.").waitFor();
  expect(await profile.getByRole("heading", { name: "التاريخ الطبي والعلامات الحيوية" }).count()).toBe(0);
  await profile.getByRole("heading", { name: "موافقات التواصل" }).waitFor();
  expect(apiCalls.some(path => /medical-history|problems|vitals|referrals|diagnoses|intake-history/.test(path))).toBe(false);
  // Direct calls are refused server-side, whatever the screen shows.
  const reception = await journey.login("reception");
  for (const section of ["medical-history", "vitals", "problems", "referrals", "diagnoses", "intake-history"]) {
    const response = await journey.api(`/api/patients/${own.id}/${section}`, reception.cookie);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toMatch(ARABIC);
  }
  await context.close();
  expect(await journey.ddlLog()).toEqual([]);
});


it("HTTP: the arrival panel follows grants and scope, never the role label", async () => {
  const { rows: [own] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-3'");
  const reception = await journey.login("reception"); // patient scope all, no grants
  const panel = await journey.api(`/api/patients/${own.id}/arrival-panel`, reception.cookie);
  expect(panel.status).toBe(200);
  expect(panel.headers.get("cache-control")).toMatch(/no-store/);
  const body = await panel.json();
  for (const key of ["money", "cases", "ortho", "appointments"]) expect(body).not.toHaveProperty(key);
  expect(body.canCollect).toBe(false);
  const noScope = await journey.login("noScope");
  const refused = await journey.api(`/api/patients/${own.id}/arrival-panel`, noScope.cookie);
  expect(refused.status).toBe(403);
  expect((await refused.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: the workflow summary projects by grant; identity-only gets no clinical, schedule or money keys", async () => {
  const { rows: [own] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  const doctor = await journey.login("doctor");
  const clinical = await (await journey.api(`/api/patients/${own.id}/workflow`, doctor.cookie)).json();
  expect(clinical.patient.medicalAlert).toBe("حساسية بنسلين تجريبية");
  expect(clinical).toHaveProperty("lastVisit");
  expect(clinical).not.toHaveProperty("financial");
  const reception = await journey.login("reception");
  const identity = await journey.api(`/api/patients/${own.id}/workflow`, reception.cookie);
  expect(identity.status).toBe(200);
  const body = await identity.json();
  for (const key of ["lastVisit", "activePlans", "financial", "nextAppointment", "alerts"]) expect(body).not.toHaveProperty(key);
  expect(body.patient).not.toHaveProperty("medicalAlert");
  expect(await journey.ddlLog()).toEqual([]);
});

for (const width of [390, 1280]) {
  it(`browser: governed owner opens all six classic tabs, eight treatment sections and scoped account at ${width}px`, async () => {
    const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-3'");
    const context = await journey.browser.newContext({ viewport: { width, height: 900 }, locale: "ar" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      await journey.browserLogin(page, "owner");
      const calls: string[] = [];
      const failures: string[] = [];
      page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) calls.push(request.method() + " " + path); });
      page.on("response", response => {
        const path = new URL(response.url()).pathname;
        if (path.startsWith("/api/patients/") && response.status() >= 400) failures.push(response.status() + " " + path);
      });
      page.on("pageerror", error => failures.push(error.message));
      await page.goto(`${journey.baseUrl}/patients/${patient.id}`);
      const file = page.getByTestId("canonical-patient-profile");
      await file.getByTestId("patient-tab-summary").waitFor();
      expect(await file.locator('[data-testid^="patient-tab-"]').count()).toBe(6);
      expect(calls.some(c => /\/(ledger|prescriptions|documents|materials)$/.test(c))).toBe(false);
      await file.getByTestId("patient-tab-treatment").click();
      expect(await file.locator('[data-testid^="patient-subtab-"]').count()).toBe(8);
      expect(await file.getByTestId("patient-treatment-section").locator("option").count()).toBe(8);
      const read = (path: string) => page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === path && r.request().method() === "GET"
          && (path.startsWith("/api/patients/") || url.searchParams.get("patientId") === String(patient.id));
      });
      const base = "/api/patients/" + patient.id + "/";
      const chart = read(base + "chart");
      await file.getByTestId("canonical-dental-chart").locator("summary").click();
      expect((await chart).status()).toBe(200);
      for (const sub of ["plans", "cases", "endo", "ortho", "lab", "referrals", "materials"]) {
        const result = read(sub === "lab" ? "/api/lab" : sub === "ortho" ? "/api/ortho" : base + sub);
        if (width < 640) await file.getByTestId("patient-treatment-section").selectOption(sub);
        else await file.getByTestId(`patient-subtab-${sub}`).click();
        expect(new URL(page.url()).searchParams.get("sub")).toBe(sub);
        if (sub === "plans") await file.getByRole("button", { name: "عرض الخطط السريرية", exact: true }).click();
        if (sub === "cases") await file.getByRole("button", { name: "عرض الحالات وترتيب الخطة", exact: true }).click();
        if (sub === "endo") await file.getByTestId("canonical-endo").locator("summary").click();
        if (sub === "ortho") await file.getByRole("button", { name: "عرض حالات التقويم", exact: true }).click();
        expect((await result).status(), sub).toBe(200);
        if (sub === "referrals") await file.getByRole("heading", { name: "الإحالات", exact: true }).waitFor();
        if (sub === "materials") await file.getByText("لا توجد مواد مسجلة مصروفة لهذا المريض بعد").waitFor();
      }
      await file.getByTestId("patient-tab-today").click();
      await file.getByText("لا توجد زيارة مفتوحة اليوم.").waitFor();
      await file.getByTestId("patient-tab-account").click();
      await file.getByText("SYN-J-INV", { exact: true }).waitFor();
      expect(await file.getByTestId("account-canonical-balance").getAttribute("data-currency")).toBe("YER");
      const labInvoice = read("/api/invoices");
      await file.getByTestId("canonical-invoice-lab-orders").locator("summary").click();
      expect((await labInvoice).status()).toBe(200);
      await page.reload();
      await file.getByText("SYN-J-INV", { exact: true }).waitFor();
      await file.getByTestId("patient-tab-prescriptions").click();
      await file.getByText("لا توجد روشتات محفوظة لهذا المريض.").waitFor();
      await file.getByTestId("patient-tab-files").click();
      await file.getByTestId("canonical-documents").waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      expect(calls.filter(c => /^(POST|PUT|PATCH|DELETE) /.test(c))).toEqual([]);
      expect(calls.some(c => c.endsWith("/api/inventory"))).toBe(false);
      expect(failures).toEqual([]);
      expect(await journey.ddlLog()).toEqual([]);
    } finally { await context.close(); }
  }, 90_000);
}

it("browser: a reception deep link does not mount a ledger or clinical controls without grants", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-3'");
  const context = await journey.browser.newContext();
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "reception");
    const reads: string[] = [];
    page.on("request", request => reads.push(new URL(request.url()).pathname));
    for (const tab of ["account", "prescriptions", "treatment&sub=ortho", "files", "today"]) {
      await page.goto(`${journey.baseUrl}/patients/${patient.id}?tab=${tab}`);
      await page.getByTestId("patient-tab-summary").waitFor();
      expect(await page.locator('[data-testid^="patient-tab-"]').count()).toBe(1);
      expect(await page.getByText("SYN-J-INV", { exact: true }).count()).toBe(0);
    }
    expect(reads.filter(c => /\/(ledger|prescriptions|materials|ortho|documents|clinical)$/.test(c))).toEqual([]);
  } finally { await context.close(); }
}, 90_000);

it("browser: cashier with patient ledger alone can read the account but not clinical tabs or invoice print", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-3'");
  const context = await journey.browser.newContext();
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "cashier");
    await page.goto(`${journey.baseUrl}/patients/${patient.id}?tab=account`);
    await page.getByText("SYN-J-INV", { exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "طباعة الفاتورة" }).count()).toBe(0);
    expect(await page.getByTestId("patient-account-collect").count()).toBe(0);
    expect(await page.locator('[data-testid^="patient-tab-"]').count()).toBe(2);
    expect(await page.getByTestId("patient-tab-treatment").count()).toBe(0);
    const cashier = await journey.login("cashier");
    for (const section of ["prescriptions", "materials"]) {
      const denied = await journey.api(`/api/patients/${patient.id}/${section}`, cashier.cookie);
      expect(denied.status).toBe(403);
    }
  } finally { await context.close(); }
}, 75_000);

it("browser: a doctor can open the current projected visit in its file without the account", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  await journey.db.query("INSERT INTO visits (patient_name, patient_id, doctor_id, chief_complaint) VALUES ('مريض تجريبي أول',$1,$2,'ملاحظة الزيارة التجريبية')", [patient.id, journey.parties.doctor]);
  const context = await journey.browser.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await journey.browserLogin(page, "doctor");
    await page.goto(`${journey.baseUrl}/patients/${patient.id}?tab=today`);
    await page.getByTestId("canonical-visit-notes").getByText("ملاحظة الزيارة التجريبية").waitFor();
    expect(await page.getByTestId("patient-tab-account").count()).toBe(0);
    expect(await page.getByTestId("patient-tab-prescriptions").count()).toBe(0);
    expect(await page.getByRole("button", { name: "حفظ التوثيق", exact: true }).count()).toBe(0);
    const doctor = await journey.login("doctor");
    const denied = await journey.api(`/api/patients/${patient.id}/ledger`, doctor.cookie);
    expect(denied.status).toBe(403);
  } finally { await context.close(); }
}, 65_000);

it("browser: collection-enabled reception registers the selected patient then collects once from their account", async () => {
  const { rows: [target] } = await journey.db.query<{ id: number; invoice: number }>(
    "SELECT patient_id AS id, id AS invoice FROM invoices WHERE invoice_number='SYN-J-INV'");
  const owner = await journey.login("owner");
  expect((await journey.api("/api/shifts", owner.cookie, {
    method: "POST", body: JSON.stringify({ opening: { YER: "0", SAR: "0", USD: "0" } }),
  })).status).toBe(201);
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "collector");
    await page.goto(journey.baseUrl + "/patients/" + target.id);
    const profile = page.getByTestId("canonical-patient-profile");
    const booking = profile.getByRole("link", { name: "حجز موعد", exact: true });
    const bookUrl = new URL((await booking.getAttribute("href", {timeout:8000}))!, journey.baseUrl);
    expect(bookUrl.pathname).toBe("/appointments"); expect(bookUrl.searchParams.get("bookPatient")).toBe(String(target.id));
    expect(bookUrl.searchParams.get("bookName")).toBe("مريض تجريبي ثالث");
    expect(await profile.getByTestId("patient-prescription-new").count()).toBe(0);
    const registered = page.waitForResponse(r => new URL(r.url()).pathname === "/api/visits" && r.request().method() === "POST");
    page.once("dialog", dialog => dialog.accept());
    await profile.getByRole("button", { name: "تسجيل وصول بدون موعد" }).click();
    expect(await (await registered).json()).toMatchObject({ patientId: target.id, status: "waiting" });
    const panel = page.getByRole("dialog", {name: "لوحة الوصول"});
    await panel.getByRole("button", {name: "إغلاق"}).click();
    await profile.getByRole("button", { name: "الحساب والتحصيل" }).click();
    await profile.getByTestId("patient-account-collect").click();
    const modal = page.getByRole("dialog", { name: "تحصيل دفعة", exact: true });
    await modal.getByLabel("فاتورة الهدف").selectOption(String(target.invoice));
    await modal.getByLabel("المبلغ", { exact: true }).fill("10");
    const submitted = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/payments");
    await modal.getByRole("button", { name: "سجّل الدفعة", exact: true }).click();
    expect((await submitted).status()).toBe(201);
    await profile.getByText("سُجّلت الدفعة وحُدّث حساب المريض.").waitFor({ timeout: 8000 });
    expect(await profile.locator('a[href^="/print/receipt/"]').count()).toBe(0);
    expect(await profile.getByTestId("patient-tab-treatment").count()).toBe(0);
    expect(await profile.getByTestId("patient-tab-files").count()).toBe(0);
    await page.reload();
    await profile.getByTestId("patient-account-collect").waitFor();
    expect((await journey.db.query("SELECT patient_id, invoice_id FROM payments WHERE invoice_id=$1", [target.invoice])).rows)
      .toEqual([{ patient_id: target.id, invoice_id: target.invoice }]);
  } finally { await context.close(); }
}, 75_000);

it("browser: composer follows active clinician admission, not ownership; opening and closing do not issue or share", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  for (const role of ["owner", "prescriber"] as const) {
    const context = await journey.browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await journey.browserLogin(page, role);
      const writes: string[] = [];
      page.on("request", r => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/prescriptions") writes.push(r.method()); });
      await page.goto(journey.baseUrl + "/patients/" + patient.id + "?tab=prescriptions");
      await page.getByTestId("patient-tab-prescriptions").waitFor();
      const trigger = page.getByTestId("patient-prescription-new");
      if (role === "prescriber") {
        await trigger.click();
        await page.getByRole("heading", { name: "إصدار وصفة طبية (روشتة)" }).waitFor();
        expect(await page.getByRole("button", { name: /إرسال واتساب/ }).count()).toBe(0);
        await page.getByRole("button", { name: /إضافة دواء جديد/ }).click();
        await page.getByPlaceholder(/^Drug name/).fill("SYNTHETIC-NONMEDICINE-DRAFT");
        await page.getByRole("button", { name: "معاينة مسودة غير محفوظة" }).click();
        const preview = page.getByRole("region", { name: "معاينة مسودة غير محفوظة" });
        await preview.getByText(/SYNTHETIC-NONMEDICINE-DRAFT/).waitFor();
        await preview.getByText(/لا تُطبع ولا تُصرف/).waitFor();
        await preview.getByRole("button", { name: "إغلاق المعاينة" }).click();
        await page.getByRole("button", { name: "إلغاء", exact: true }).click();
        await page.getByRole("heading", { name: "إصدار وصفة طبية (روشتة)" }).waitFor({ state: "detached" });
      } else expect(await trigger.count()).toBe(0);
      expect(writes).toEqual([]);
    } finally { await context.close(); }
  }
}, 75_000);

it("browser: saved synthetic active and void prescriptions open exact read-only print previews without issuing or sharing", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>("SELECT id FROM patients WHERE patient_number='SYN-J-2'");
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await journey.browserLogin(page, "prescriber");
    const writes: string[] = [];
    context.on("request", request => {
      if (!["GET", "HEAD"].includes(request.method()) || new URL(request.url()).origin !== journey.baseUrl) writes.push(new URL(request.url()).pathname);
    });
    for (const status of ["active", "void"]) {
      const marker = "SYNTHETIC-NONMEDICINE-" + status;
      const { rows: [rx] } = await journey.db.query<{ id: number }>(
        `INSERT INTO prescriptions(patient_id,items,instructions_lang,status,void_reason,voided_by,voided_at,created_by,doctor_party_id)
        VALUES ($1,$2::jsonb,'both',$3,$4,$5,$6,$7,$8) RETURNING id`,
        [patient.id, JSON.stringify([{ name: marker, dose: "TEST", frequency: "TEST", duration: "TEST" }]), status,
          status === "void" ? "TEST" : null, status === "void" ? ACCOUNTS.prescriber.username : null,
          status === "void" ? new Date() : null, ACCOUNTS.prescriber.username, journey.parties.prescriber]);
      await page.goto(journey.baseUrl + "/patients/" + patient.id + "?tab=prescriptions");
      const link = page.getByRole("link", { name: new RegExp((status === "void" ? "عرض الوصفة المبطلة" : "فتح نسخة للطباعة") + " رقم " + rx.id + " ") });
      const [preview] = await Promise.all([context.waitForEvent("page", { timeout: 12_000 }), link.click()]);
      await preview.waitForLoadState("domcontentloaded");
      expect(preview.url()).toBe(journey.baseUrl + "/print/prescription/" + patient.id + "?rx=" + rx.id);
      await preview.getByText(marker, { exact: false }).first().waitFor({ timeout: 8_000 });
      expect((await preview.locator("body").innerText()).includes("VOIDED")).toBe(status === "void");
      await preview.close();
    }
    expect(writes).toEqual([]);
  } finally { await context.close(); }
});

it("browser: owner reviews readiness and seats the exact visit in the patient cockpit; a scoped doctor never gets a global chair map", async () => {
  const { rows: [patient] } = await journey.db.query<{ id: number }>(`
    INSERT INTO patients(patient_number,full_name,primary_doctor_id,medical_alert)
    VALUES ('SYN-COCKPIT','اختبار قمرة المريض',$1,'تنبيه القمرة التجريبي') RETURNING id`, [journey.parties.limitedQueue]);
  const { rows: [visit] } = await journey.db.query<{ id: number }>(`
    INSERT INTO visits(patient_name,patient_id,doctor_id,status,arrived_at)
    VALUES ('اختبار قمرة المريض',$1,$2,'waiting',NOW()) RETURNING id`, [patient.id, journey.parties.limitedQueue]);
  for (const role of ["limitedQueue", "deskQueue", "owner"] as const) {
    const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await journey.browserLogin(page, role);
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() !== "GET") writes.push(request.method() + " " + new URL(request.url()).pathname);
      });
      await page.goto(journey.baseUrl + "/patients/" + patient.id);
      const profile = page.getByTestId("canonical-patient-profile");
      await profile.getByRole("heading", { name: "اختبار قمرة المريض" }).waitFor();
      const cockpit = profile.getByTestId("patient-context-strip");
      if (role === "owner") {
        await profile.getByTestId("patient-tab-today").getByTestId("patient-today-open-badge").waitFor();
        expect(await profile.getByTestId("patient-tab-today").getAttribute("aria-description")).toBe("توجد زيارة مفتوحة اليوم");
      }
      if (role === "limitedQueue") {
        expect(await cockpit.count()).toBe(0);
        expect(writes).toEqual([]);
        continue;
      }
      if (role === "deskQueue") {
        await cockpit.getByRole("button", { name: /أقِرّ الجاهزية/ }).waitFor();
        expect(await profile.getByText(/تنبيه القمرة التجريبي/).count()).toBe(0);
        expect(await cockpit.getByRole("listitem").count()).toBe(4);
        expect(await cockpit.getByText("دفع", { exact: true }).count()).toBe(0);
        expect(writes).toEqual([]);
        continue;
      }
      await cockpit.getByText(/تنبيه القمرة التجريبي/).waitFor();
      await cockpit.getByRole("list", { name: "مراحل الزيارة" }).waitFor();
      await cockpit.getByRole("button", { name: /أقِرّ الجاهزية/ }).click();
      await cockpit.getByText("جاهز ✓").waitFor();
      await cockpit.getByRole("button", { name: /^إدخال إلى الكرسي/ }).click();
      await cockpit.getByText(/على الكرسي .*منذ/).waitFor();
      expect(writes).toEqual(["PATCH /api/visits/" + visit.id, "PATCH /api/visits/" + visit.id]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    } finally { await context.close(); }
  }
  const { rows } = await journey.db.query("SELECT id,status,chair,cleared_by FROM visits WHERE patient_id=$1", [patient.id]);
  expect(rows).toEqual([{ id: visit.id, status: "in_chair", chair: expect.any(Number), cleared_by: ACCOUNTS.owner.username }]);
  expect((await journey.db.query("SELECT actor FROM audit_log WHERE entity='visit' AND entity_id=$1 AND action='visit.clear'", [String(visit.id)])).rows)
    .toEqual([{ actor: ACCOUNTS.owner.username }]);
}, 65_000);

it("browser: personal scope saves without promising access to an unlinked file", async () => {
  const page = await journey.browser.newPage({ locale: "ar" });
  try {
    await journey.browserLogin(page, "creatorOwn");
    await page.getByRole("link", { name: "المرضى" }).first().click();
    await page.getByRole("button", { name: "+ مريض جديد" }).click();
    await page.getByLabel("الاسم الكامل").fill("شخص اصطناعي منفصل");
    await page.getByLabel("رقم الجوال").fill("0577799999");
    await page.getByRole("button", { name: "احفظ الملف", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "أُنشئ ملف شخص اصطناعي منفصل" }).waitFor();
    expect(new URL(page.url()).pathname).toBe("/patients");
    expect(await page.locator('a[href^="/patients/"]').filter({hasText: "شخص اصطناعي منفصل"}).count()).toBe(0);
  } finally { await page.close(); }
});

it("browser: a failed search clears the old directory without reporting a successful empty result", async () => {
  const page = await journey.browser.newPage({ locale: "ar" });
  try {
    await journey.browserLogin(page, "doctor");
    await page.getByRole("link", { name: "المرضى" }).first().click();
    await page.getByText("مريض تجريبي أول").waitFor();
    await page.route("**/api/patients?q=*", route => route.fulfill({
      status: 503, json: { message: "تعذّر تحديث البحث." },
    }));
    await page.getByLabel("بحث عن مريض").fill("SYN-J-2");
    await page.getByRole("alert").filter({hasText:"تعذّر تحديث البحث."}).waitFor();
    expect(await page.locator('a[href^="/patients/"]').count()).toBe(0);
    expect(await page.getByText("لا توجد نتائج مطابقة لخيارات البحث أو الفلتر.").count()).toBe(0);
    await page.unroute("**/api/patients?q=*");
    await page.getByLabel("بحث عن مريض").fill("SYN-J-1");
    await page.getByText("مريض تجريبي أول").waitFor();
  } finally { await page.close(); }
});

it("native patient tabs preserve the familiar order, load sections on demand and retain no unauthorized tabs", async () => {
  const {rows:[patient]} = await journey.db.query<{id:number}>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  const cases: [Key, string[]][] = [
    ["owner", ["summary","treatment","today","account","prescriptions","files"]],
    ["doctor", ["summary","treatment","today"]],
    ["reception", ["summary"]],
    ["workspaceAssistant", ["summary","treatment","today","files"]],
    ["workspaceCashier", ["summary","account"]],
    ["workspaceAccountant", ["summary"]],
    ["workspaceManager", ["summary"]],
  ];
  for (const width of [1280,390]) {
    for (const [account, tabs] of cases) {
      const context = await journey.browser.newContext({viewport:{width,height:900},locale:"ar"});
      try {
        const page = await context.newPage();
        await journey.browserLogin(page, account);
        const requests: string[] = [];
        page.on("request", request => requests.push(new URL(request.url()).pathname));
        await page.goto(`${journey.baseUrl}/patients/${patient.id}`);
        const profile=page.getByTestId("canonical-patient-profile");
        await profile.getByRole("heading", {name:"مريض تجريبي أول"}).waitFor();
        const nav=profile.getByRole("navigation",{name:"أقسام ملف المريض"});
        expect(await nav.getByRole("button").evaluateAll(nodes => nodes.map(node=>node.getAttribute("data-testid")?.replace("patient-tab-","")))).toEqual(tabs);
        expect(requests.some(path=>/\/(ledger|documents|prescriptions|ceph|materials)$/.test(path))).toBe(false);
        if (account === "owner") {
          await profile.getByTestId("patient-tab-treatment").click();
          expect(await profile.getByTestId("patient-treatment-section").locator("option").count()).toBe(8);
          if (width < 640) await profile.getByTestId("patient-treatment-section").selectOption("ortho");
          else await profile.getByTestId("patient-subtab-ortho").click();
          await profile.getByRole("button",{name:"عرض حالات التقويم"}).waitFor();
          await profile.getByTestId("patient-tab-files").click();
          await profile.getByTestId("canonical-documents").locator("summary").click();
          await expect.poll(()=>requests.includes(`/api/patients/${patient.id}/documents`)).toBe(true);
          await profile.getByTestId("patient-tab-prescriptions").click();
          await expect.poll(()=>requests.includes(`/api/patients/${patient.id}/prescriptions`)).toBe(true);
          // Returning to summary retains no visible clinical editor from other tabs.
          await profile.getByTestId("patient-tab-summary").click();
          expect(await profile.getByTestId("canonical-workspace-panel-files").isVisible()).toBe(false);
        }
        expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
      } finally { await context.close(); }
    }
  }
  expect(await journey.ddlLog()).toEqual([]);
}, 180_000);

it("revoked patient ledger grant denies the old session and removes the account tab on fresh login", async () => {
  const {rows:[patient]}=await journey.db.query<{id:number}>("SELECT id FROM patients WHERE patient_number='SYN-J-1'");
  const cashier=await journey.login("workspaceCashier");
  const path=`/api/patients/${patient.id}/ledger`;
  expect((await journey.api(path,cashier.cookie)).status).toBe(200);
  const {rows:[original]}=await journey.db.query<{permissions:string}>("SELECT permissions FROM users WHERE id=$1",[journey.ids.workspaceCashier]);
  try {
    const owner=await journey.login("owner");
    const saved=await journey.api(`/api/staff-access/${journey.ids.workspaceCashier}`,owner.cookie,{
      method:"PATCH",body:JSON.stringify({expectedRevision:1,patientScope:"all",appointmentScope:"none",grants:{}})
    });
    expect(saved.status).toBe(200);
    expect((await journey.api(path,cashier.cookie)).status).toBe(401);
    const fresh=await journey.login("workspaceCashier");
    expect((await journey.api(path,fresh.cookie)).status).toBe(403);
    const context=await journey.browser.newContext({viewport:{width:390,height:844},locale:"ar"});
    try {
      const page=await context.newPage();
      await journey.browserLogin(page,"workspaceCashier");
      let ledgerCalls=0;
      page.on("request",request=>{if(new URL(request.url()).pathname===path)ledgerCalls++});
      await page.goto(`${journey.baseUrl}/patients/${patient.id}?tab=account`);
      const profile=page.getByTestId("canonical-patient-profile");
      await profile.getByRole("heading",{name:"مريض تجريبي أول"}).waitFor();
      expect(await profile.getByTestId("patient-tab-account").count()).toBe(0);
      expect(ledgerCalls).toBe(0);
    } finally { await context.close(); }
  } finally {
    await journey.db.query("UPDATE users SET permissions=$1 WHERE id=$2",[original.permissions,journey.ids.workspaceCashier]);
  }
  expect(await journey.ddlLog()).toEqual([]);
}, 90_000);
