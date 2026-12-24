/**
 * M2 slices 11–13 — canonical Today queue, arrival, queue moves and chair readiness, built application,
 * owned database and server.
 *
 * UI → HTTP → DB with password logins: the queue lists only visits inside the actor's
 * patient scope, the arrival needs `visits.manage` and a patient inside the scope,
 * refusals carry an Arabic `message`, the screen calls only canonical routes, and no
 * request runs DDL. Synthetic data only.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ARABIC = /[؀-ۿ]/;
const MANAGE = { "visits.manage": true } as const;
const CHECKOUT = { ...MANAGE, "finance.invoices.view": true, "finance.payments.view": true,
  "finance.patient-ledger.view": true, "finance.payments.collect": true } as const;
const ACCOUNTS = {
  front: { username: "canon-q-front", role: "reception", display: "استقبال التحصيل", patientScope: "all", grants: CHECKOUT },
  cashier: { username: "canon-q-cashier", role: "cashier", display: "أمين الصندوق", patientScope: "all", grants: CHECKOUT },
  limited: { username: "canon-q-limited", role: "reception", display: "استقبال محدود", doctor: true, patientScope: "own", grants: CHECKOUT },
  owner: { username: "canon-q-owner", role: "admin", display: "المالك التجريبي" },
  reception: { username: "canon-q-reception", role: "reception", display: "استقبال الصالة", patientScope: "all", grants: { ...MANAGE, "patients.operational-summary.view": true } },
  viewer: { username: "canon-q-viewer", role: "reception", display: "شاشة اطلاع", patientScope: "all" },
  doctor: { username: "canon-q-doctor", role: "doctor", display: "طبيب تقويم تجريبي", doctor: true, patientScope: "own", grants: { ...MANAGE, "clinical.plans.view": true } },
  other: { username: "canon-q-other", role: "doctor", display: "طبيب آخر تجريبي", doctor: true, patientScope: "own" },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
let mine = 0, theirs = 0;

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 13, accounts: ACCOUNTS, ownerKey: "owner",
    async seed(db, _ids, parties) {
      const patient = async (number: string, name: string, doctor: number) =>
        (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone,primary_doctor_id) VALUES($1,$2,'0500000000',$3) RETURNING id", [number, name, doctor])).rows[0].id;
      mine = await patient("SYN-QJ-1", "مريضة الطبيب التجريبية", parties.doctor!);
      theirs = await patient("SYN-QJ-2", "مريض الطبيب الآخر", parties.other!);
      await db.query("INSERT INTO visits(patient_name,note,patient_id,doctor_id,arrived_at) VALUES('مريض الطبيب الآخر','ملاحظة وصول تجريبية',$1,$2,GREATEST(NOW() - interval '40 minutes', (date_trunc('day', NOW() AT TIME ZONE 'Asia/Aden') AT TIME ZONE 'Asia/Aden')))", [theirs, parties.other!]);
      // Forty minutes ago, but never before the clinic's midnight: just after midnight in
      // Aden "forty minutes ago" is yesterday, and the Today queue rightly omits it.
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

const arrive = (cookie: string, body: unknown) => journey.api("/api/visits", cookie, { method: "POST", body: JSON.stringify(body) });

it("HTTP: the queue follows the patient scope; the arrival needs visits.manage and a patient inside the scope", async () => {
  const reception = await journey.login("reception");
  const all = await journey.api("/api/visits", reception.cookie);
  expect(all.status).toBe(200);
  expect(all.headers.get("cache-control")).toMatch(/no-store/);
  expect(await all.json()).toMatchObject({ canManage: true, projection: { note: true }, visits: [{ patientName: "مريض الطبيب الآخر", note: "ملاحظة وصول تجريبية" }] });

  const doctor = await journey.login("doctor");
  expect((await (await journey.api("/api/visits", doctor.cookie)).json()).visits).toEqual([]);
  const outside = await arrive(doctor.cookie, { patientId: theirs, patientName: "x" });
  const missing = await arrive(doctor.cookie, { patientId: 999_999, patientName: "x" });
  expect([outside.status, missing.status]).toEqual([404, 404]);
  expect(await outside.json()).toEqual(await missing.json());

  const viewer = await journey.login("viewer");
  const denied = await arrive(viewer.cookie, { patientName: "مريض مرفوض" });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);
  const view = await journey.api("/api/visits?view=reception-handoff", reception.cookie);
  expect(view.status).toBe(403);
  expect((await view.json()).message).toMatch(ARABIC);

  const own = await arrive(doctor.cookie, { patientId: mine, patientName: "مريضة الطبيب التجريبية" });
  expect(own.status).toBe(201);
  const created = await own.json();
  expect(created).toMatchObject({ patientId: mine, doctorId: journey.parties.doctor });
  const again = await arrive(doctor.cookie, { patientId: mine, patientName: "مريضة الطبيب التجريبية" });
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ code: "visit_already_active", visitId: created.id });
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: reception opens the Today queue from the shell, sees the waiting patient and registers a walk-in", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  const failures: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`);
  });
  await journey.browserLogin(page, "reception");
  apiCalls.length = 0; failures.length = 0;
  await page.locator('a[href="/visits"]:visible').first().click();
  await page.waitForURL(/\/visits$/);
  const waiting = page.getByTestId("waiting-list");
  await waiting.getByText("مريض الطبيب الآخر").waitFor();
  await waiting.getByText("ملاحظة وصول تجريبية").waitFor();
  const form = page.getByTestId("arrival-form");
  await form.getByLabel("اسم المريض").fill("مراجع بلا ملف");
  await form.getByLabel("هاتف المريض").fill("0577777777");
  await form.getByRole("button", { name: "وصل" }).click();
  await form.getByRole("status").filter({ hasText: "سُجّل وصول مراجع بلا ملف." }).waitFor();
  await waiting.getByText("مراجع بلا ملف").waitFor();
  await waiting.getByText("0577777777", { exact: true }).waitFor();
  expect(await waiting.getByRole("link", { name: "مريض الطبيب الآخر" }).getAttribute("href")).toBe(`/patients/${theirs}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // Only canonical routes: the queue, its readiness, and the file search (debounced, may not fire).
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path)).every(path => ["/api/visits", "/api/visits/readiness", "/api/patients"].includes(path))).toBe(true);
  expect(apiCalls).toContain("/api/visits");
  expect(failures).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT a.actor FROM audit_log a JOIN visits v ON a.entity = 'visit' AND a.entity_id = v.id::text WHERE a.action = 'visit.create' AND v.patient_name = 'مراجع بلا ملف'");
  expect(rows.map(row => row.actor)).toEqual(["canon-q-reception"]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: a doctor without visits.manage sees only its own patients' queue and no arrival form", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  const page = await context.newPage();
  await journey.browserLogin(page, "other");
  await page.goto(`${journey.baseUrl}/visits`);
  await page.getByTestId("canonical-today-queue").waitFor();
  await page.getByTestId("waiting-list").getByText("مريض الطبيب الآخر").waitFor();
  expect(await page.getByTestId("arrival-form").count()).toBe(0);
  expect(await page.getByText("ملاحظة وصول تجريبية").count()).toBe(0);
  await page.getByText("كراسٍ ضمن نطاقك الآن").waitFor();
  expect(await page.getByText("فارغ", { exact: true }).count()).toBe(0);
  expect(await page.getByText("كراسٍ فارغة").count()).toBe(0);
  await context.close();
});

const patch = (cookie: string, id: number, body: unknown) => journey.api(`/api/visits/${id}`, cookie, { method: "PATCH", body: JSON.stringify(body) });

it("HTTP: queue moves need visits.manage and a visit inside the scope; not-yet-canonical actions refuse", async () => {
  const { rows: [theirs] } = await journey.db.query<{ id: number }>("SELECT id FROM visits WHERE patient_name = 'مريض الطبيب الآخر'");
  const doctor = await journey.login("doctor");
  const outside = await patch(doctor.cookie, theirs.id, { action: "finish" });
  const missing = await patch(doctor.cookie, 999_999, { action: "finish" });
  expect([outside.status, missing.status]).toEqual([404, 404]);
  expect(await outside.json()).toEqual(await missing.json());
  const other = await journey.login("other");
  const denied = await patch(other.cookie, theirs.id, { action: "call", chair: 1 });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);
  const reception = await journey.login("reception");
  // M2 slice 90d: deferring is a money decision (finance.payments.collect), never visits.manage.
  const defer = await patch(reception.cookie, theirs.id, { action: "defer" });
  expect(defer.status).toBe(403);
  expect((await defer.json()).message).toMatch(ARABIC);
  expect((await journey.db.query("SELECT 1 FROM audit_log WHERE action = 'visit.payment_deferred'")).rows).toEqual([]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: reception calls, seats and finishes a waiting patient from the canonical queue", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`);
  });
  await journey.browserLogin(page, "reception");
  failures.length = 0;
  await page.goto(`${journey.baseUrl}/visits`);
  const row = page.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: "مريض الطبيب الآخر" });
  await row.getByRole("button", { name: "نداء إلى كرسي 1" }).click();
  await page.getByTestId("move-message").filter({ hasText: "تنبيه: لم تُقَرّ جاهزية المريض بعد" }).waitFor();
  const chair = page.getByTestId("chair-1");
  await chair.getByText("نُودي على مريض الطبيب الآخر").waitFor();
  const next = page.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: "مراجع بلا ملف" });
  expect(await next.getByRole("button", { name: "نداء إلى كرسي 1", exact: true }).isDisabled()).toBe(true);
  await page.getByRole("region", { name: "نُودي عليهم" }).getByRole("button", { name: "دخل الكرسي" }).click();
  await chair.getByRole("link", { name: "مريض الطبيب الآخر", exact: true }).waitFor();
  await chair.getByRole("button", { name: "أنهِ الجلوس" }).click();
  await page.getByTestId("move-message").filter({ hasText: "انتهت زيارة مريض الطبيب الآخر." }).waitFor();
  await chair.getByText("فارغ").waitFor();
  expect(await page.getByRole("region", { name: "الجلسة القادمة" }).count()).toBe(0);
  expect(await page.locator('[data-testid^="next-session-"]').count()).toBe(0);
  expect(failures).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT a.action, a.actor FROM audit_log a JOIN visits v ON a.entity = 'visit' AND a.entity_id = v.id::text WHERE v.patient_name = 'مريض الطبيب الآخر' ORDER BY a.id");
  expect(rows).toEqual([
    { action: "visit.call", actor: "canon-q-reception" }, { action: "visit.seat", actor: "canon-q-reception" }, { action: "visit.finish", actor: "canon-q-reception" },
  ]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: reception reads the readiness checklist and acknowledges it; a viewer without grants sees no checklist", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  const page = await context.newPage();
  await journey.browserLogin(page, "reception");
  await page.goto(`${journey.baseUrl}/visits`);
  const row = page.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: "مريضة الطبيب التجريبية" });
  await row.getByText("لا تنبيهات طبية").waitFor();
  await row.getByRole("button", { name: "أقِرّ الجاهزية" }).click();
  await page.getByTestId("move-message").filter({ hasText: "أُقِرّت جاهزية مريضة الطبيب التجريبية." }).waitFor();
  await row.getByText("جاهز — أقرّه canon-q-reception").waitFor();
  expect(await row.getByRole("button", { name: "أقِرّ الجاهزية" }).count()).toBe(0);
  await context.close();

  const viewer = await journey.login("viewer");
  const view = await (await journey.api("/api/visits/readiness", viewer.cookie)).json();
  expect(view.projection).toEqual({ checklist: "none", balances: false });
  for (const item of view.items) expect(item).not.toHaveProperty("checklist");
  const other = await journey.login("other");
  const outside = await journey.api(`/api/visits/readiness?patientId=${mine}`, other.cookie);
  expect(outside.status).toBe(404);
  expect((await outside.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("restores the signed register only with complete front desk authority, preserves patient binding and audits exact checkout", async () => {
  const signed = await journey.db.query<{ id: number }>(
    "INSERT INTO visits(patient_name,patient_id,doctor_id,status,arrived_at,signed_at,signed_by) VALUES('مريض الطبيب الآخر',$1,$2,'done',NOW(),NOW(),'SYN') RETURNING id",
    [theirs, journey.parties.other]);
  const visitId = signed.rows[0].id;
  const url = "/api/visits?view=reception-handoff";
  for (const key of ["cashier", "doctor", "reception", "viewer"] as const) {
    const { cookie } = await journey.login(key);
    const denied = await journey.api(url, cookie);
    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain("مريض الطبيب الآخر");
  }
  const limited = await journey.login("limited");
  const limitedList = await journey.api(url, limited.cookie);
  expect(limitedList.status).toBe(200);
  expect((await limitedList.json()).items).toEqual([]);
  const owner = await journey.login("owner");
  for (const suffix of ["&date=2026-02-30", "&view=reception-handoff", "&patientId=1"]) {
    expect((await journey.api(url + suffix, owner.cookie)).status).toBe(400);
  }
  const read = await journey.api(url, owner.cookie);
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toMatch(/no-store/);
  const list = await read.json();
  expect(list.items).toMatchObject([{ patientId: theirs, visitId, status: "pending" }]);
  expect(Object.keys(list.items[0]).sort()).toEqual(["handledReason", "patientId", "patientName", "patientNumber", "signedAt", "status", "visitId"]);
  const walkout = `/api/visits/${visitId}/walkout?patientId=`;
  expect((await journey.api(walkout + mine, owner.cookie)).status).toBe(404);
  expect((await journey.api(walkout + theirs + "&patientId=" + theirs, owner.cookie)).status).toBe(404);
  expect((await journey.api(walkout + theirs, owner.cookie)).status).toBe(200);
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "front");
    await page.goto(`${journey.baseUrl}/visits`);
    await page.getByRole("tab", { name: "الانتظار والكراسي" }).waitFor();
    await page.getByRole("tab", { name: /التحصيل والخروج/ }).click();
    const action = page.getByRole("link", { name: `فتح تحصيل الزيارة #${visitId}` });
    await action.waitFor();
    expect(await action.getAttribute("href")).toBe(`/patients/${theirs}?tab=today&checkoutVisit=${visitId}`);
    await action.click();
    await page.locator("#requested-visit-checkout").waitFor();
    await page.getByRole("button", { name: "تمت المعالجة", exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "احجز", exact: true }).count()).toBe(0);
    page.once("dialog", dialog => { void dialog.accept("تأكيد التجربة"); });
    const response = page.waitForResponse(r => new URL(r.url()).pathname === `/api/visits/${visitId}/reception-handoff`);
    await page.getByRole("button", { name: "تمت المعالجة", exact: true }).click();
    expect((await response).status()).toBe(200);
  } finally { await context.close(); }
  expect((await (await journey.api(url, owner.cookie)).json()).items).toMatchObject([{ visitId, status: "handled" }]);
  expect((await journey.db.query("SELECT actor FROM audit_log WHERE entity='visit' AND entity_id=$1 AND action='visit.reception_handoff_completed'", [String(visitId)])).rows)
    .toEqual([{ actor: ACCOUNTS.front.username }]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("a linked arrival opens only the permitted groups; the front desk can collect but operational reception cannot", async () => {
  for (const key of ["reception", "front"] as const) {
    const phone = key === "front" ? "0500000004" : "0500000003";
    const name = key === "front" ? "اختبار وصول للتحصيل" : "اختبار وصول للصالة";
    const number = "SYN-QJ-" + phone.slice(-1);
    await journey.db.query("INSERT INTO patients(patient_number,full_name,phone) VALUES($1,$2,$3)", [number,name,phone]);
    const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
    try {
      const page = await context.newPage();
      await journey.browserLogin(page, key);
      await page.goto(`${journey.baseUrl}/visits`);
      const form = page.getByTestId("arrival-form");
      await form.getByLabel("اسم المريض").fill(name);
      await form.getByRole("button", { name: new RegExp(number) }).click();
      await form.getByRole("button", { name: "وصل" }).click();
      const dialog = page.getByRole("dialog", { name: "لوحة الوصول" });
      await dialog.getByRole("heading", { name }).waitFor();
      expect(await dialog.getByText(/بلا موعد اليوم/).count()).toBe(0);
      expect(await dialog.getByRole("button", { name: "تحصيل مبلغ آخر" }).count()).toBe(key === "front" ? 1 : 0);
      await dialog.getByRole("button", { name: /إلى الانتظار/ }).click();
      await page.getByTestId("waiting-list").getByText(name).waitFor();
    } finally { await context.close(); }
  }
  expect(await journey.ddlLog()).toEqual([]);
});

it("Today at /: repeat a call, return, seat, finish and book the next session with the verified doctor", async () => {
  const name = "مراجع متابعة الصالة";
  const doctor = (await journey.db.query("INSERT INTO parties(kind,name,is_active) VALUES('doctor','طبيب متابعة تجريبي',TRUE) RETURNING id")).rows[0].id;
  const patient = (await journey.db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-QJ-RET',$1,$2) RETURNING id", [name,doctor])).rows[0].id;
  const clinical = (await journey.db.query("INSERT INTO clinical_cases(patient_id,specialty,title,responsible_party_id,created_by) VALUES($1,'general','حالة متابعة',$2,'synthetic') RETURNING id", [patient,doctor])).rows[0].id;
  const visit = (await journey.db.query("INSERT INTO visits(patient_name, patient_id, case_id, doctor_id,status,arrived_at) VALUES($1,$2,$3,$4,'waiting',NOW()) RETURNING id",[name,patient,clinical,doctor])).rows[0].id;
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    await page.goto(journey.baseUrl + "/");
    const board = page.getByTestId("canonical-today-queue");
    const waiting = board.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: name });
    const call = waiting.getByRole("button", { name: "نداء إلى كرسي 1", exact: true });
    await call.click();
    const called = board.getByRole("region", { name: "نُودي عليهم" });
    await called.getByText(name, { exact: true }).waitFor();
    await called.getByRole("button", { name: "إعادة النداء" }).click();
    await board.getByTestId("move-message").filter({ hasText: "أُعيد النداء" }).waitFor();
    await called.getByRole("button", { name: "لم يستجب" }).click();
    await call.click();
    await called.getByRole("button", { name: "دخل الكرسي" }).click();
    await board.getByTestId("chair-1").getByRole("button", { name: "أنهِ الجلوس" }).click();
    const panel = board.getByRole("region", { name: "الجلسة القادمة" });
    const form = panel.getByTestId(`next-session-${visit}`);
    await form.getByText("الطبيب المسؤول الحالي: طبيب متابعة تجريبي").waitFor();
    expect(await board.getByTestId(`next-session-${visit}`).count()).toBe(1);
    expect(await form.getByRole("button", { name: "بعد ٤ أسابيع" }).getAttribute("aria-pressed")).toBe("true");
    await form.getByRole("button", { name: "بعد أسبوعين" }).click();
    const date = await form.getByLabel("التاريخ", { exact: true }).inputValue();
    expect(date).toBe((await journey.db.query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Aden')::date+14,'YYYY-MM-DD') AS d")).rows[0].d);
    await form.getByLabel("الوقت", { exact: true }).fill("11:00");
    await form.getByRole("button", { name: "تأكيد حجز الجلسة القادمة", exact: true }).click();
    await form.getByRole("status").filter({ hasText: "حُجزت الجلسة القادمة" }).waitFor();
    expect((await journey.db.query("SELECT doctor_id FROM appointments WHERE patient_id=$1",[patient])).rows).toEqual([{ doctor_id: doctor }]);
    expect(await form.getByRole("button", { name: "تأكيد حجز الجلسة القادمة" }).count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});

it("a malformed arrival or movement response never reports success", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "reception");
    const name = "لقطة حركة غير مكتملة";
    const { rows: [row] } = await journey.db.query<{ id: number }>("INSERT INTO visits(patient_name,arrived_at) VALUES($1,NOW()) RETURNING id", [name]);
    await page.goto(journey.baseUrl + "/visits");
    const form = page.getByTestId("arrival-form");
    await page.route("**/api/visits", route => route.request().method() === "POST" ? route.fulfill({ status: 201, json: {} }) : route.continue());
    await form.getByLabel("اسم المريض").fill("اختبار وصول بلا نتيجة");
    await form.getByRole("button", { name: "وصل", exact: true }).click();
    await form.getByRole("alert").waitFor();
    expect(await form.getByRole("status").count()).toBe(0);
    expect(await page.getByRole("dialog", { name: "لوحة الوصول" }).count()).toBe(0);
    await page.route(`**/api/visits/${row.id}`, route => route.request().method() === "PATCH" ? route.fulfill({ status: 200, json: {} }) : route.continue());
    const waiting = page.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: name });
    await waiting.getByRole("button", { name: "نداء إلى كرسي 1", exact: true }).click();
    await page.locator('[data-testid="move-message"][role="alert"]').waitFor();
    expect((await journey.db.query("SELECT status FROM visits WHERE id=$1", [row.id])).rows[0].status).toBe("waiting");
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});

it("a refused queue refresh closes the linked arrival panel and clears the patient name", async () => {
  const name = "اختبار إبطال الاطلاع", number = "SYN-QJ-REVOKE";
  await journey.db.query("INSERT INTO patients(patient_number,full_name,phone) VALUES($1,$2,'0500000007')", [number,name]);
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "reception");
    await page.goto(journey.baseUrl + "/visits");
    const form = page.getByTestId("arrival-form");
    await form.getByLabel("اسم المريض").fill(name);
    await form.getByRole("button", { name: new RegExp(number) }).click();
    await form.getByRole("button", { name: "وصل", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "لوحة الوصول" });
    await dialog.getByRole("heading", { name }).waitFor();
    await page.route("**/api/visits", route => route.fulfill({ status: 403, json: { message: "تغير نطاق الصالة" } }));
    const denied = page.waitForResponse(r => new URL(r.url()).pathname === "/api/visits" && r.status() === 403);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await denied;
    await dialog.waitFor({ state: "detached" });
    expect(await page.getByTestId("waiting-list").count()).toBe(0);
    expect(await page.locator("body").textContent()).not.toContain(name);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});

it("own-scope operator: never infer a free chair or identify a hidden occupant, even on a conflict", async () => {
  const own = "مراجع اختبار تعارض الكرسي";
  const hidden = "مراجع طبيب آخر على الكرسي";
  const ids = await journey.db.query<{ id: number; patient_name: string }>(
    `INSERT INTO visits(patient_name,doctor_id,status,chair,arrived_at,seated_at)
     VALUES($1,$2,'waiting',NULL,NOW(),NULL), ($3,$4,'in_chair',1,NOW(),NOW()) RETURNING id,patient_name`,
    [own,journey.parties.doctor,hidden,journey.parties.other]);
  const visitId = ids.rows.find(row => row.patient_name === own)!.id;
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "doctor");
    await page.goto(journey.baseUrl + "/visits");
    const board = page.getByTestId("canonical-today-queue");
    const waiting = board.getByTestId("waiting-list").getByRole("listitem").filter({ hasText: own });
    await waiting.getByText(own, { exact: true }).waitFor();
    await board.getByTestId("chair-1").getByText("لا مريض ظاهر ضمن نطاقك").waitFor();
    expect(await board.getByText("فارغ", { exact: true }).count()).toBe(0);
    expect(await board.getByRole("button", { name: /إجلاس على كرسي/ }).count()).toBe(0);
    expect(await board.textContent()).not.toContain(hidden);
    const conflict = page.waitForResponse(r => new URL(r.url()).pathname === "/api/visits/" + visitId && r.request().method() === "PATCH");
    await waiting.getByRole("button", { name: "نداء إلى كرسي 1", exact: true }).click();
    const result = await conflict;
    expect(result.status()).toBe(409);
    expect(await result.text()).not.toContain(hidden);
    await board.locator('[data-testid="move-message"][role="alert"]').waitFor();
    expect(await board.textContent()).not.toContain(hidden);
    expect((await journey.db.query("SELECT status,chair FROM visits WHERE id=$1",[visitId])).rows[0]).toEqual({ status:"waiting", chair:null });
    expect(await journey.ddlLog()).toEqual([]);
  } finally {
    await context.close();
    // Free this fixture's chair, not another journey's queue.
    await journey.db.query("UPDATE visits SET status='done',finished_at=NOW() WHERE id=ANY($1::int[])",[ids.rows.map(row => row.id)]);
  }
});

it("Today /: expected arrivals, missed, cancelled and move-to-date stay inside the granted calendar", async () => {
  const today = (await journey.db.query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Aden')::date,'YYYY-MM-DD') AS d")).rows[0].d;
  const seed = async (suffix: number, name: string) => {
    const patient = (await journey.db.query("INSERT INTO patients(patient_number,full_name) VALUES($1,$2) RETURNING id", ["SYN-QJ-A"+suffix,name])).rows[0].id;
    const appointment = (await journey.db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,$2::date,$3) RETURNING id", [patient,today,suffix === 2 ? "00:00" : (10+suffix)+":00"])).rows[0].id;
    return { appointment, name, patient };
  };
  const arrived = await seed(1,"وصول من لوحة اليوم");
  const missed = await seed(2,"غياب من لوحة اليوم");
  const cancelled = await seed(3,"إلغاء من لوحة اليوم");
  const moving = await seed(4,"نقل من لوحة اليوم");
  // Keep this scenario independently runnable, including across the clinic's midnight.
  const finished = (await journey.db.query<{ id: number }>(
    `INSERT INTO visits(patient_name,doctor_id,status,arrived_at,finished_at)
     VALUES('زيارة منجزة من لوحة اليوم',$1,'done',
       GREATEST(NOW() - interval '2 minutes', (date_trunc('day', NOW() AT TIME ZONE 'Asia/Aden') AT TIME ZONE 'Asia/Aden')),NOW())
     RETURNING id`, [journey.parties.doctor])).rows[0].id;
  const scope = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await scope.newPage();
    await journey.browserLogin(page, "reception");
    const calendars: string[] = [];
    page.on("request", r => { if (new URL(r.url()).pathname === "/api/appointments") calendars.push(r.url()); });
    await page.goto(journey.baseUrl + "/visits");
    await page.getByTestId("arrival-form").waitFor();
    expect(await page.getByText(arrived.name).count()).toBe(0);
    expect(calendars).toEqual([]);
    const refused = await journey.api(`/api/appointments/${missed.appointment}`, (await journey.login("reception")).cookie, {
      method: "PATCH", body: JSON.stringify({ action: "no_show" }),
    });
    expect(refused.status).toBe(403);
  } finally { await scope.close(); }
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    await page.goto(journey.baseUrl + "/");
    const board = page.getByTestId("canonical-today-queue");
    const expected = board.getByRole("region", { name: "مُنتظَرو اليوم" });
    const row = (entry: { name: string }) => expected.getByRole("listitem").filter({ hasText: entry.name });
    const move = row(moving).getByRole("link", { name: "نقل", exact: true });
    expect(await move.getAttribute("href")).toBe(`/appointments?date=${today}`);
    await row(arrived).getByRole("button", { name: "وصل", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "لوحة الوصول" });
    await dialog.getByRole("heading", { name: arrived.name }).waitFor();
    await dialog.getByRole("button", { name: /إلى الانتظار/ }).click();
    await board.getByTestId("waiting-list").getByText(arrived.name).waitFor();
    await row(arrived).waitFor({ state: "hidden" });
    expect((await journey.db.query("SELECT patient_id FROM visits WHERE appointment_id=$1", [arrived.appointment])).rows)
      .toEqual([{ patient_id: arrived.patient }]);
    const outcome = (id: number) => page.waitForResponse(r => new URL(r.url()).pathname === "/api/appointments/" + id && r.request().method() === "PATCH");
    page.once("dialog", alert => void alert.accept());
    const noShow = outcome(missed.appointment);
    await row(missed).getByRole("button", { name: "لم يحضر" }).click();
    expect((await noShow).status()).toBe(200);
    await row(missed).waitFor({ state: "hidden" });
    expect((await journey.db.query("SELECT status FROM appointments WHERE id=$1", [missed.appointment])).rows[0].status).toBe("no_show");
    const cancel = row(cancelled).getByRole("button", { name: "إلغاء" });
    page.once("dialog", prompt => void prompt.dismiss());
    await cancel.click();
    expect((await journey.db.query("SELECT status FROM appointments WHERE id=$1", [cancelled.appointment])).rows[0].status).toBe("booked");
    page.once("dialog", prompt => void prompt.accept(""));
    const cancellation = outcome(cancelled.appointment);
    await cancel.click();
    expect((await cancellation).status()).toBe(200);
    await row(cancelled).waitFor({ state: "hidden" });
    expect((await journey.db.query("SELECT status,cancel_reason FROM appointments WHERE id=$1", [cancelled.appointment])).rows[0])
      .toEqual({ status: "cancelled", cancel_reason: "أُلغي من شاشة اليوم" });
    expect((await journey.db.query("SELECT count(*)::int AS count FROM visits WHERE appointment_id IN ($1,$2,$3)", [cancelled.appointment, missed.appointment, moving.appointment])).rows[0].count).toBe(0);
    await board.getByRole("button", { name: "أُنجز", exact: true }).click();
    const completed = board.getByRole("region", { name: "أُنجز اليوم" });
    const clinical = completed.locator(`a[href="/visits/${finished}"]`);
    await clinical.waitFor();
    expect(await clinical.textContent()).toBe("التوثيق والإنهاء");
    expect(await board.getByTestId("today-footer").textContent()).toContain("أُنجز اليوم:");
    await board.getByRole("button", { name: "الكل", exact: true }).click();
    await move.click();
    await page.waitForURL(`**/appointments?date=${today}`);
    expect(await page.getByLabel("تاريخ المواعيد").inputValue()).toBe(today);
    await page.getByTestId("canonical-appointments-day").getByText(moving.name, { exact: false }).first().waitFor();
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});
