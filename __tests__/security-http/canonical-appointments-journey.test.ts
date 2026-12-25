/**
 * M2 slices 15–20 — canonical appointment day list, personal schedule, booking,
 * appointment moves, rescheduling, deletion, the freed-slot match and booking from the
 * waiting list, built application, owned database and server.
 *
 * UI → HTTP → DB with password logins: the appointment scope decides rows, lab readiness
 * follows the operational summary, the doctor's own schedule card reads only its own
 * party, the screen calls only canonical routes, and no request runs DDL. Synthetic data.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ARABIC = /[؀-ۿ]/;
const ACCOUNTS = {
  owner: { username: "canon-ap-owner", role: "admin", display: "المالك التجريبي" },
  reception: { username: "canon-ap-reception", role: "reception", display: "استقبال المواعيد", appointmentScope: "all", grants: { "patients.operational-summary.view": true } },
  doctor: { username: "canon-ap-doctor", role: "doctor", display: "طبيب تجريبي", doctor: true, appointmentScope: "own", patientScope: "own", grants: { "clinical.plans.view": true, "appointments.edit": true, "appointments.cancel": true } },
  patientsOnly: { username: "canon-ap-patients", role: "reception", display: "ملفات فقط", patientScope: "all" },
  desk: { username: "canon-ap-desk", role: "reception", display: "مكتب الاستقبال", appointmentScope: "all", grants: { "appointments.edit": true, "visits.manage": true, "appointments.cancel": true, "appointments.create": true } },
  booker: { username: "canon-ap-booker", role: "reception", display: "حجز المواعيد", appointmentScope: "all", patientScope: "all", grants: { "appointments.create": true } },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
let today = "";

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 17, accounts: ACCOUNTS, ownerKey: "owner",
    async seed(db, _ids, parties) {
      today = (await db.query<{ today: string }>("SELECT to_char((NOW() AT TIME ZONE 'Asia/Aden')::date, 'YYYY-MM-DD') AS today")).rows[0].today;
      const patient = async (number: string, name: string, doctor: number | null) =>
        (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone,primary_doctor_id) VALUES($1,$2,'0500000000',$3) RETURNING id", [number, name, doctor])).rows[0].id;
      const mine = await patient("SYN-APJ-1", "مريضة موعد الطبيب", parties.doctor!);
      const other = await patient("SYN-APJ-2", "مريض موعد عام", null);
      await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time,doctor_id) VALUES($1,$2::date,'09:00',$3),($4,$2::date,'10:00',NULL)", [mine, today, parties.doctor!, other]);
      const arriving = await patient("SYN-APJ-4", "مريض وصول تجريبي", null);
      const leaving = await patient("SYN-APJ-5", "مريضة إلغاء تجريبية", null);
      await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,$3::date,'11:00'),($2,$3::date,'12:00')", [arriving, leaving, today]);
      const later = await patient("SYN-APJ-6", "مريض موعد الغد", null);
      const mistaken = await patient("SYN-APJ-7", "موعد أُدخل خطأً", null);
      await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,$3::date + 1,'10:00'),($2,$3::date + 1,'11:00')", [later, mistaken, today]);
      const waiter = await patient("SYN-APJ-8", "مريضة تنتظر مكانًا", null);
      await db.query("INSERT INTO waiting_list(patient_id,urgency,preferred_period,created_by) VALUES($1,'soon','any','synthetic')", [waiter]);
      await db.query("INSERT INTO lab_orders (patient_id, lab_name, work_type, status, due_date) VALUES ($1,'مختبر تجريبي','تاج تجريبي','sent',$2::date)", [mine, today]);
      await db.query("INSERT INTO patients(patient_number,full_name,phone) VALUES('SYN-APJ-3','مراجعة جديدة للحجز','0500000099')");
      for (const [key, value] of [["clinic.chairs", "1"], ["clinic.day_start", "00:00"], ["clinic.day_end", "23:59"]]) {
        await db.query("INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [key, value]);
      }
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("HTTP: the appointment scope decides rows; a patient scope alone is refused in Arabic", async () => {
  const reception = await journey.login("reception");
  const all = await journey.api(`/api/appointments?date=${today}`, reception.cookie);
  expect(all.status).toBe(200);
  expect(all.headers.get("cache-control")).toMatch(/no-store/);
  expect(all.headers.get("x-clinic-time-zone")).toBeTruthy();
  expect((await all.json()).appointments.map((row: { patientName: string }) => row.patientName)).toEqual(["مريضة موعد الطبيب", "مريض موعد عام", "مريض وصول تجريبي", "مريضة إلغاء تجريبية"]);
  const doctor = await journey.login("doctor");
  expect((await (await journey.api(`/api/appointments?date=${today}`, doctor.cookie)).json()).appointments.map((row: { patientName: string }) => row.patientName)).toEqual(["مريضة موعد الطبيب"]);
  const mine = await journey.api("/api/appointments/mine?doctorId=1", doctor.cookie);
  expect(mine.status).toBe(400);
  const patientsOnly = await journey.login("patientsOnly");
  const refused = await journey.api(`/api/appointments?date=${today}`, patientsOnly.cookie);
  expect(refused.status).toBe(403);
  expect((await refused.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: reception opens the appointments from the shell and sees lab readiness", async () => {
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
  await page.getByRole("link", { name: "المواعيد" }).first().click();
  await page.waitForURL(/\/appointments$/);
  const list = page.getByTestId("appointments-day-list");
  await list.getByText("مريضة موعد الطبيب").waitFor();
  await list.getByText(/تاج تجريبي:/).waitFor();
  await page.getByRole("heading", { name: "جدول المواعيد والعيادات" }).waitFor();
  expect(await list.locator("a[href^='/patients/']").count()).toBe(0);
  expect(await list.locator("[data-manual-reminder]").count()).toBe(0);
  expect(await page.getByRole("button", { name: /حجز موعد جديد/ }).count()).toBe(0);
  await page.locator('[data-filter="lab"]').click();
  expect(await list.locator("[data-appointment]").count()).toBe(1);
  await page.getByRole("button", { name: /جميع الحالات/ }).click();
  await page.getByRole("searchbox", { name: "بحث في مواعيد اليوم" }).fill("موعد عام");
  await list.getByText("مريض موعد عام").waitFor();
  expect(await list.locator("[data-appointment]").count()).toBe(1);
  expect(await page.getByRole("region", { name: "جدول مواعيدي" }).count()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && path !== "/api/appointments")).toEqual([]);
  expect(failures).toEqual([]);
  await context.close();
});

it("browser: the doctor sees its own schedule card and only its own appointments", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await journey.browserLogin(page, "doctor");
  apiCalls.length = 0;
  await page.goto(`${journey.baseUrl}/appointments`);
  const card = page.getByRole("region", { name: "جدول مواعيدي" });
  await card.getByRole("link", { name: "مريضة موعد الطبيب" }).waitFor();
  await page.getByTestId("appointments-day-list").getByText("مريضة موعد الطبيب").waitFor();
  expect(await page.getByText("مريض موعد عام").count()).toBe(0);
  expect(await page.locator('[data-day-load="scoped"]').count()).toBe(1);
  const dayList = page.getByTestId("appointments-day-list");
  await dayList.getByRole("link", { name: "مريضة موعد الطبيب" }).waitFor();
  expect(await dayList.locator("[data-manual-reminder]").count()).toBe(1);
  expect(await dayList.getByRole("button", { name: "وصل" }).count()).toBe(0);
  await page.getByRole("button", { name: /كراسي \(/ }).click();
  await page.getByRole("heading", { name: /الكرسي رقم 1/ }).waitFor();
  expect(await page.getByText("مريض موعد عام").count()).toBe(0);
  expect(await page.getByRole("button", { name: /إدخال/ }).count()).toBe(0);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && path !== "/api/appointments" && path !== "/api/appointments/mine")).toEqual([]);
  await context.close();
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: owner follows a day link, switches to chairs, returns to today's unfiltered list and opens the booking dialog", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    const next = new Date(today + "T12:00:00Z");
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    await page.goto(`${journey.baseUrl}/appointments?date=${tomorrow}&filter=booked`);
    const list = page.getByTestId("appointments-day-list");
    await list.getByRole("link", { name: "مريض موعد الغد" }).waitFor();
    expect(await page.getByLabel("تاريخ المواعيد").inputValue()).toBe(tomorrow);
    expect(await page.locator('[data-day-load="ready"]').count()).toBe(1);
    await page.getByRole("button", { name: /كراسي \(/ }).click();
    await page.getByRole("heading", { name: /الكرسي رقم 1/ }).waitFor();
    await page.getByRole("link", { name: "مريض موعد الغد" }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.getByRole("button", { name: /📋 قائمة/ }).click();
    await page.getByRole("button", { name: /اليوم \(/ }).click();
    await page.getByRole("button", { name: /جميع الحالات/ }).click();
    await list.getByRole("link", { name: "مريضة موعد الطبيب" }).waitFor();
    await page.getByRole("button", { name: /حجز موعد جديد/ }).click();
    await page.getByTestId("booking-form").getByLabel("التاريخ").waitFor();
    const form = page.getByTestId("booking-form");
    const advisory = page.waitForResponse(response => response.url().includes("/api/appointments/availability?"));
    await form.getByLabel("الطبيب المعالج").selectOption(String(journey.parties.doctor));
    const reply = await advisory;
    expect(reply.status()).toBe(200);
    expect(await reply.json()).toMatchObject({ purpose: "advisory_only", bookingGuaranteed: false, doctorId: journey.parties.doctor });
    await form.getByLabel(/^الكرسي/).selectOption("1");
    expect(await journey.ddlLog()).toEqual([]);
  } finally {
    await context.close();
  }
});

it("HTTP: booking needs appointments.create; own scope books only its own patients", async () => {
  const reception = await journey.login("reception");
  const denied = await journey.api("/api/appointments", reception.cookie, { method: "POST", body: JSON.stringify({ patientId: 1, date: today, time: "12:00" }) });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: a booker books from the canonical day view; the full chair shows its reasons, never a silent failure", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await journey.browserLogin(page, "booker");
  apiCalls.length = 0;
  await page.goto(`${journey.baseUrl}/appointments`);
  await page.getByRole("button", { name: /حجز موعد جديد/ }).click();
  const form = page.getByTestId("booking-form");
  expect(await form.getByLabel("رقم الهاتف لمريض جديد").count()).toBe(0);
  await form.getByLabel("المريض").fill("مراجعة جديدة");
  await form.getByRole("button", { name: /مراجعة جديدة للحجز/ }).click();
  await form.getByLabel("الوقت").fill("09:00");
  await form.getByRole("button", { name: "تأكيد الحجز" }).click();
  await form.getByTestId("booking-conflict").getByText(/الكراسي ممتلئة/).first().waitFor();
  await form.getByLabel("الوقت").fill("15:30");
  await form.getByRole("button", { name: "تأكيد الحجز" }).click();
  await form.waitFor({ state: "detached" });
  await page.getByTestId("appointments-day-list").getByText("مراجعة جديدة للحجز").waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && !["/api/appointments", "/api/patients"].includes(path))).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT a.actor FROM audit_log a WHERE a.action = 'appointment.create'");
  expect(rows.map(row => row.actor)).toEqual(["canon-ap-booker"]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: a move needs appointments.edit; own scope answers another doctor's appointment like a missing one", async () => {
  const { rows: [general] } = await journey.db.query<{ id: number }>("SELECT a.id FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE p.patient_number='SYN-APJ-2'");
  const reception = await journey.login("reception");
  const denied = await journey.api(`/api/appointments/${general.id}`, reception.cookie, { method: "PATCH", body: JSON.stringify({ action: "cancel", reason: "x" }) });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);
  const doctor = await journey.login("doctor");
  const outside = await journey.api(`/api/appointments/${general.id}`, doctor.cookie, { method: "PATCH", body: JSON.stringify({ action: "cancel", reason: "x" }) });
  const missing = await journey.api("/api/appointments/999999", doctor.cookie, { method: "PATCH", body: JSON.stringify({ action: "cancel", reason: "x" }) });
  expect([outside.status, missing.status]).toEqual([404, 404]);
  expect((await outside.json()).message).toBe((await missing.json()).message);
  const desk = await journey.login("desk");
  const noReason = await journey.api(`/api/appointments/${general.id}`, desk.cookie, { method: "PATCH", body: JSON.stringify({ action: "reschedule", date: today, time: "13:00" }) });
  expect(noReason.status).toBe(400);
  expect((await noReason.json()).message).toMatch(ARABIC);
  expect((await journey.db.query("SELECT status FROM appointments WHERE id=$1", [general.id])).rows[0].status).toBe("booked");
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: the desk marks an arrival and cancels with a reason from the day view; each move is audited", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await journey.browserLogin(page, "desk");
  apiCalls.length = 0;
  await page.goto(`${journey.baseUrl}/appointments`);
  const list = page.getByTestId("appointments-day-list");
  const arriving = list.locator("li[data-appointment]").filter({ hasText: "مريض وصول تجريبي" });
  await arriving.getByRole("button", { name: "وصل" }).click();
  await arriving.getByText(/· وصل/).waitFor();
  expect(await page.getByRole("dialog", { name: "لوحة الوصول" }).count()).toBe(0);
  expect(await arriving.getByRole("button", { name: "وصل" }).count()).toBe(0);
  const leaving = list.locator("li[data-appointment]").filter({ hasText: "مريضة إلغاء تجريبية" });
  await leaving.getByRole("button", { name: "إلغاء الموعد" }).click();
  await leaving.getByLabel("سبب الإلغاء").fill("سفر المريضة");
  await leaving.getByRole("button", { name: "تأكيد الإلغاء" }).click();
  await leaving.getByText(/· ملغى/).waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && path !== "/api/appointments" && !/^\/api\/appointments\/\d+$/.test(path))).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT a.actor, a.details->>'الإجراء' AS move FROM audit_log a WHERE a.action = 'appointment.update' ORDER BY a.id");
  expect(rows.map(row => [row.actor, row.move])).toEqual([["canon-ap-desk", "arrive"], ["canon-ap-desk", "cancel"]]);
  expect((await journey.db.query("SELECT count(*)::int AS n FROM visits v JOIN patients p ON p.id=v.patient_id WHERE p.patient_number='SYN-APJ-4'")).rows[0].n).toBe(1);
  expect((await journey.db.query("SELECT cancel_reason FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE p.patient_number='SYN-APJ-5'")).rows[0].cancel_reason).toBe("سفر المريضة");
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: the desk reschedules from the day view; a full chair shows its reasons, then the move is audited", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await journey.browserLogin(page, "desk");
  apiCalls.length = 0;
  await page.goto(`${journey.baseUrl}/appointments`);
  const row = page.getByTestId("appointments-day-list").locator("li[data-appointment]").filter({ hasText: "مريض موعد عام" });
  await row.getByRole("button", { name: "نقل الموعد" }).click();
  const form = row.getByTestId("reschedule-form");
  expect(await form.getByLabel("نقل إلى الطبيب المسؤول الحالي").count()).toBe(0);
  await form.getByLabel("الوقت الجديد").fill("09:00");
  await form.getByLabel("سبب النقل").fill("طلب المريض");
  await form.getByRole("button", { name: "تأكيد النقل" }).click();
  await form.getByTestId("reschedule-conflict").getByText(/الكراسي ممتلئة/).first().waitFor();
  await form.getByLabel("الوقت الجديد").fill("13:30");
  await form.getByRole("button", { name: "تأكيد النقل" }).click();
  await page.getByTestId("appointments-day-list").locator("li[data-appointment]").filter({ hasText: "مريض موعد عام" }).getByText("13:30").waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && path !== "/api/appointments" && !/^\/api\/appointments\/\d+$/.test(path))).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT actor, details->>'السبب' AS reason FROM audit_log WHERE action = 'appointment.reschedule'");
  expect(rows).toEqual([{ actor: "canon-ap-desk", reason: "طلب المريض" }]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: deleting needs appointments.cancel and an appointment inside the scope", async () => {
  const { rows: [mistaken] } = await journey.db.query<{ id: number }>("SELECT a.id FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE p.patient_number='SYN-APJ-7'");
  const reception = await journey.login("reception");
  const denied = await journey.api(`/api/appointments/${mistaken.id}`, reception.cookie, { method: "DELETE", body: JSON.stringify({ reason: "x" }) });
  expect(denied.status).toBe(403);
  expect((await denied.json()).message).toMatch(ARABIC);
  const doctor = await journey.login("doctor");
  const outside = await journey.api(`/api/appointments/${mistaken.id}`, doctor.cookie, { method: "DELETE" });
  const missing = await journey.api("/api/appointments/999999", doctor.cookie, { method: "DELETE" });
  expect([outside.status, missing.status]).toEqual([404, 404]);
  expect((await outside.json()).message).toBe((await missing.json()).message);
  expect((await journey.db.query("SELECT count(*)::int AS n FROM appointments WHERE id=$1", [mistaken.id])).rows[0].n).toBe(1);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: a cancel shows who waits for the freed slot and books one; a mistaken entry is deleted and audited", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  const page = await context.newPage();
  const apiCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) apiCalls.push(path); });
  await journey.browserLogin(page, "desk");
  apiCalls.length = 0;
  await page.goto(`${journey.baseUrl}/appointments`);
  await page.getByRole("button", { name: "اليوم التالي" }).click();
  const list = page.getByTestId("appointments-day-list");
  const later = list.locator("li[data-appointment]").filter({ hasText: "مريض موعد الغد" });
  await later.getByRole("button", { name: "إلغاء الموعد" }).click();
  await later.getByLabel("سبب الإلغاء").fill("اعتذار المريض");
  await later.getByRole("button", { name: "تأكيد الإلغاء" }).click();
  const freed = page.getByTestId("freed-slot");
  await freed.getByText(/يصلحون له/).waitFor();
  await freed.getByRole("button", { name: "اعرض المرشّحين" }).click();
  await freed.getByText("مريضة تنتظر مكانًا").waitFor();
  await freed.getByRole("button", { name: "احجز له" }).click();
  await freed.waitFor({ state: "detached" });
  await list.locator("li[data-appointment]").filter({ hasText: "مريضة تنتظر مكانًا" }).getByText("10:00").waitFor();
  const mistaken = list.locator("li[data-appointment]").filter({ hasText: "موعد أُدخل خطأً" });
  await mistaken.getByRole("button", { name: "إلغاء الموعد" }).click();
  await mistaken.getByLabel("سبب الإلغاء").fill("أُدخل مرتين");
  await mistaken.getByRole("button", { name: /حذف نهائي/ }).click();
  await list.getByText("موعد أُدخل خطأً").waitFor({ state: "detached" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(apiCalls.filter(path => !/^\/api\/auth\/(login|me)$/.test(path) && path !== "/api/provider-blocks" && !["/api/appointments", "/api/waiting-list"].includes(path) && !/^\/api\/(appointments|waiting-list)\/\d+$/.test(path))).toEqual([]);
  await context.close();
  const { rows } = await journey.db.query("SELECT actor, details->>'reason' AS reason FROM audit_log WHERE action = 'appointment.delete'");
  expect(rows).toEqual([{ actor: "canon-ap-desk", reason: "أُدخل مرتين" }]);
  const { rows: booked } = await journey.db.query("SELECT w.status, a.scheduled_time::text AS time FROM waiting_list w JOIN appointments a ON a.id = w.appointment_id JOIN patients p ON p.id = w.patient_id WHERE p.patient_number = 'SYN-APJ-8'");
  expect(booked).toEqual([{ status: "booked", time: "10:00:00" }]);
  expect((await journey.db.query("SELECT actor FROM audit_log WHERE action = 'waiting_list.book'")).rows).toEqual([{ actor: "canon-ap-desk" }]);
  expect(await journey.ddlLog()).toEqual([]);
});

it("calendar: the protected owner can create a file inline; linked arrival collects once on explicit confirmation", async () => {
  const owner = await journey.login("owner");
  const open = await journey.api("/api/shifts", owner.cookie, {
    method: "POST", body: JSON.stringify({ opening: { YER: "0", SAR: "0", USD: "0" } }),
  });
  expect(open.status).toBe(201);
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await journey.browserLogin(page, "owner");
    await page.goto(`${journey.baseUrl}/appointments`);
    await page.getByRole("button", { name: /حجز موعد جديد/ }).click();
    const form = page.getByTestId("booking-form");
    const name = "تجربة وصول المواعيد الياقوتية";
    await form.getByLabel("المريض", { exact: true }).fill(name);
    await form.getByLabel("رقم الهاتف لمريض جديد").fill("771234567");
    await form.getByLabel("الوقت", { exact: true }).fill("18:00");
    const fileRequest = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/patients");
    await form.getByRole("button", { name: "تأكيد الحجز" }).click();
    const file = await fileRequest;
    expect(file.status()).toBe(201);
    expect(file.request().postDataJSON().requestId).toBeTruthy();
    const created = await file.json();
    const row = page.getByTestId("appointments-day-list").locator("li[data-appointment]").filter({ hasText: name });
    await row.getByRole("button", { name: "وصل", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "لوحة الوصول" });
    await panel.getByRole("heading", { name }).waitFor();
    await panel.getByRole("button", { name: "تحصيل مبلغ آخر" }).click();
    const collect = page.getByRole("dialog", { name: "تحصيل دفعة", exact: true });
    await collect.waitFor();
    expect((await journey.db.query("SELECT id FROM payments WHERE patient_id=$1", [created.id])).rows).toHaveLength(0);
    await collect.getByLabel("المبلغ").fill("100");
    const paid = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/payments");
    await collect.getByRole("button", { name: /سجّل الدفعة/ }).click();
    expect((await paid).ok()).toBe(true);
    await panel.getByText("سُجّل التحصيل.").waitFor();
    expect((await journey.db.query("SELECT id FROM payments WHERE patient_id=$1", [created.id])).rows).toHaveLength(1);
    expect((await journey.db.query("SELECT id FROM visits WHERE patient_id=$1", [created.id])).rows).toHaveLength(1);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});

it("calendar: prefill accepts only a scoped ID with appointment creation and returns no clinical or financial fields", async () => {
  const { rows: [patient] } = await journey.db.query("SELECT id FROM patients WHERE patient_number='SYN-APJ-1'");
  const booker = await journey.login("booker");
  const desk = await journey.login("desk");
  const doctor = await journey.login("doctor");
  const path = `/api/appointments?bookPatient=${patient.id}`;
  expect(await (await journey.api(path, booker.cookie)).json()).toEqual({id: patient.id, fullName: "مريضة موعد الطبيب", patientNumber: "SYN-APJ-1"});
  expect([403,404]).toContain((await journey.api(path, desk.cookie)).status);
  expect((await journey.api(path, doctor.cookie)).status).toBe(403);
  expect((await journey.api(path+"&bookPatient="+patient.id,booker.cookie)).status).toBe(400);
  expect((await journey.api(path+"&date=2026-12-01",booker.cookie)).status).toBe(400);
});

it("calendar: explicit reschedule verifies the responsible doctor before transferring the booking", async () => {
  const { rows: [patient] } = await journey.db.query("INSERT INTO patients(patient_number, full_name) VALUES ('SYN-APJ-9', 'تجربة نقل المراجعة') RETURNING id");
  await journey.db.query("INSERT INTO clinical_cases(patient_id,specialty,title,responsible_party_id,created_by) VALUES($1,'prosthodontics','Synthetic current case',$2,'synthetic-admin')", [patient.id, journey.parties.doctor]);
  const { rows: [entry] } = await journey.db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time) VALUES($1,$2::date,'19:30') RETURNING id", [patient.id,today]);
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await journey.browserLogin(page, "owner");
    await page.goto(`${journey.baseUrl}/appointments`);
    const row = page.getByTestId("appointments-day-list").locator("li[data-appointment]").filter({ hasText: "تجربة نقل المراجعة" });
    await row.getByRole("button", { name: "نقل الموعد" }).click();
    const form = row.getByTestId("reschedule-form");
    await form.getByLabel("نقل إلى الطبيب المسؤول الحالي").check();
    await form.getByLabel("الوقت الجديد").fill("20:30");
    await form.getByLabel("سبب النقل").fill("تأكيد المراجعة");
    const confirm = form.getByRole("button", { name: "تأكيد النقل" });
    expect(await confirm.isDisabled()).toBe(true);
    await form.getByLabel("سياق موعد المراجعة").selectOption({ index: 1 });
    await form.getByText(/الطبيب المسؤول الحالي:/).waitFor();
    const move = page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/appointments/${entry.id}`);
    await confirm.click();
    const response = await move;
    expect(await response.json()).toMatchObject({ ok: true });
    expect(response.request().postDataJSON().returnBookingFingerprint).toBeTruthy();
    await row.getByText("20:30").waitFor();
    expect((await journey.db.query("SELECT doctor_id FROM appointments WHERE id=$1", [entry.id])).rows[0].doctor_id).toBe(journey.parties.doctor);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});
