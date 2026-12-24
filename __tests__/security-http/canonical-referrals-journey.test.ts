/**
 * M2 slice 73 — canonical referrals, built application, owned database and server.
 * Synthetic data only.
 *
 * - HTTP: issue needs clinical.referrals.manage and a clinician link; the wrong side of a
 *   workflow step is refused with an Arabic message; a referral outside the scope is 404.
 * - Browser: the referring doctor issues an internal referral from the canonical patient
 *   file; the receiving doctor sees it in «عملي السريري» and accepts it from the file;
 *   no request runs DDL.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ARABIC = /[؀-ۿ]/;
const GRANTS = { "clinical.referrals.manage": true, "clinical.plans.view": true } as const;
const ACCOUNTS = {
  owner: { username: "canon-ref-owner", role: "admin", display: "المالك التجريبي" },
  referrer: { username: "canon-ref-a", role: "doctor", display: "د. محيل تجريبي", doctor: true, patientScope: "own", appointmentScope: "own", grants: GRANTS },
  receiver: { username: "canon-ref-b", role: "doctor", display: "د. مستقبل تجريبي", doctor: true, patientScope: "own", appointmentScope: "own", grants: GRANTS },
  desk: { username: "canon-ref-desk", role: "reception", display: "استقبال", patientScope: "all", appointmentScope: "all", grants: GRANTS },
  calendar: { username: "canon-ref-cal", role: "doctor", display: "طبيب جدول", doctor: true, appointmentScope: "own" },
  referrals: { username: "canon-ref-only", role: "doctor", display: "طبيب إحالات", doctor: true, patientScope: "own", grants: GRANTS },
  cashier: { username: "canon-ref-till", role: "cashier", display: "صندوق تجريبي", patientScope: "all", appointmentScope: "all" },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
const ids = { patient: 0, other: 0, receiverParty: 0 };
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 122, accounts: ACCOUNTS, ownerKey: "owner",
    async seed(db, _ids, parties) {
      ids.receiverParty = parties.receiver!;
      ids.patient = (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone,primary_doctor_id) VALUES ('SYN-RJ-1','مريض الإحالة التجريبي','0500000981',$1) RETURNING id", [parties.referrer!])).rows[0].id;
      ids.other = (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone) VALUES ('SYN-RJ-2','مريض بعيد','0500000982') RETURNING id")).rows[0].id;
      await db.query(`INSERT INTO appointments(patient_id, scheduled_date, scheduled_time, doctor_id, status)
        VALUES ($1, (NOW() AT TIME ZONE 'Asia/Aden')::date, '09:00', $3, 'arrived'),
        ($2, (NOW() AT TIME ZONE 'Asia/Aden')::date, '11:00', $4, 'booked'),
        ($2, (NOW() AT TIME ZONE 'Asia/Aden')::date + 1, '14:00', $4, 'cancelled')`, [ids.patient, ids.other, parties.referrer, parties.calendar]);
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("HTTP: issuer link, scope and the workflow sides", async () => {
  const desk = await journey.login("desk");
  const noLink = await journey.api(`/api/patients/${ids.patient}/referrals`, desk.cookie,
    post({ requestKey: "journey-referral-key-desk-01", kind: "internal", toPartyId: ids.receiverParty, toSpecialty: "endodontics", reason: "سبب", urgency: "routine" }));
  expect(noLink.status).toBe(403);
  expect((await noLink.json()).message).toMatch(ARABIC);
  const referrer = await journey.login("referrer");
  const outside = await journey.api(`/api/patients/${ids.other}/referrals`, referrer.cookie,
    post({ requestKey: "journey-referral-key-out-001", toName: "جهة", toSpecialty: "other", reason: "سبب", urgency: "routine" }));
  expect(outside.status).toBe(404);
  const created = await journey.api(`/api/patients/${ids.patient}/referrals`, referrer.cookie,
    post({ requestKey: "journey-referral-key-http-01", kind: "internal", toPartyId: ids.receiverParty, toSpecialty: "periodontics", reason: "تقييم لثة", urgency: "soon" }));
  expect(created.status).toBe(201);
  expect(created.headers.get("cache-control")).toContain("no-store");
  const referral = await created.json();
  const wrongSide = await journey.api(`/api/referrals/${referral.id}/transition`, referrer.cookie, post({ action: "accept" }));
  expect(wrongSide.status).toBe(403);
  expect((await wrongSide.json()).message).toMatch(/الطبيب المحال إليه/);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: issue from the file; the receiver sees it in «عملي السريري» and accepts it", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar", timezoneId: "Asia/Aden" });
  const page = await context.newPage();
  const failures: string[] = [];
  await journey.browserLogin(page, "referrer");
  page.on("response", response => { const path = new URL(response.url()).pathname; if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`); });
  await page.goto(`${journey.baseUrl}/patients/${ids.patient}?tab=treatment&sub=referrals`);
  const work = page.getByTestId("referral-work");
  await work.getByTestId("referral-issue-open").click();
  const form = work.getByTestId("referral-issue-form");
  await form.getByTestId("referral-receiver").selectOption(String(ids.receiverParty));
  await form.getByTestId("referral-specialty").selectOption("endodontics");
  await form.getByTestId("referral-reason").fill("علاج عصب للضرس 36");
  await form.getByTestId("referral-issue-save").click();
  await expect.poll(async () => (await journey.db.query("SELECT count(*)::int AS n FROM patient_referrals WHERE reason='علاج عصب للضرس 36'")).rows[0].n).toBe(1);
  const phoneNav = page.getByRole("navigation", { name: "تنقّل الهاتف" });
  const mine = phoneNav.locator('a[href="/my-work"]');
  const openMine = async () => { if (!await mine.isVisible()) await phoneNav.getByRole("button", {name:"المزيد"}).click(); await mine.click(); };
  await openMine();
  const outgoing = page.getByRole("region", { name: "أحلتَها ولم تعد بعد" });
  await outgoing.getByText("علاج عصب للضرس 36", { exact: true }).waitFor();
  const daily = page.getByRole("region", { name: "جدول مواعيدي" });
  const visit = daily.getByRole("link", { name: "مريض الإحالة التجريبي" });
  expect(await visit.getAttribute("href")).toBe(`/patients/${ids.patient}?tab=today`);
  expect(await daily.innerText()).not.toContain("مريض بعيد");
  await visit.click();
  await page.getByTestId("patient-tab-today").waitFor();
  expect(new URL(page.url()).searchParams.get("tab")).toBe("today");

  const second = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar", timezoneId: "Asia/Aden" });
  const receiverPage = await second.newPage();
  await journey.browserLogin(receiverPage, "receiver");
  receiverPage.on("response", response => { const path = new URL(response.url()).pathname; if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`); });
  await receiverPage.getByRole("navigation", { name: "شاشات الهوية الموحّدة" }).locator('a[href="/my-work"]').click();
  const incoming = receiverPage.getByRole("region", { name: "أُحيلت إليك" }).getByRole("listitem").filter({ hasText: "علاج عصب للضرس 36" });
  await incoming.getByRole("link", { name: "مريض الإحالة التجريبي" }).click();
  await receiverPage.getByTestId("patient-subtab-referrals").waitFor();
  expect(new URL(receiverPage.url()).searchParams.get("sub")).toBe("referrals");
  const { rows: [row] } = await journey.db.query<{ id: number }>("SELECT id FROM patient_referrals WHERE reason='علاج عصب للضرس 36'");
  const line = receiverPage.getByTestId("referral-work").locator(`[data-referral="${row.id}"]`);
  await line.locator('[data-step="accept"]').click();
  await line.getByTestId("referral-step-save").click();
  await expect.poll(async () => (await journey.db.query<{ s: string }>("SELECT workflow_state AS s FROM patient_referrals WHERE id=$1", [row.id])).rows[0].s).toBe("accepted");
  expect((await journey.db.query("SELECT actor FROM audit_log WHERE action='referral.accept' AND details->>'الإحالة'=$1::text", [row.id])).rows).toEqual([{ actor: "canon-ref-b" }]);
  await line.locator('[data-step="complete"]').click();
  await line.getByTestId("referral-procedure").fill("إجراء تجريبي");
  await line.getByTestId("referral-step-save").click();
  const state = async () => (await journey.db.query("SELECT workflow_state FROM patient_referrals WHERE id=$1", [row.id])).rows[0].workflow_state;
  await expect.poll(state).toBe("completed");
  await openMine();
  const returned = page.getByRole("region", { name: "عادت إليك" });
  await returned.getByText("ما أُنجز: إجراء تجريبي").waitFor();
  await returned.getByRole("link", { name: "مريض الإحالة التجريبي" }).click();
  const ack = page.getByTestId("referral-work").locator(`[data-referral="${row.id}"]`);
  await ack.locator('[data-step="acknowledge"]').click();
  await ack.getByTestId("referral-step-save").click();
  await expect.poll(state).toBe("returned_to_referrer");
  await openMine();
  await returned.getByText("لا إحالات عادت إليك بانتظار اطّلاعك.").waitFor();
  expect(failures).toEqual([]);
  await context.close();
  await second.close();
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: My Work separates calendar-only and referral-only links; unlinked staff get no personal feed", async () => {
  for (const key of ["owner", "desk", "cashier", "calendar", "referrals"] as const) {
    const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar", timezoneId: "Asia/Aden" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await journey.browserLogin(page, key);
      const reads = new Set<string>();
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/referrals/mine" || path === "/api/appointments/mine") reads.add(path);
      });
      const link = page.getByRole("navigation", { name: "شاشات الهوية الموحّدة" }).locator('a[href="/my-work"]');
      if (key !== "calendar" && key !== "referrals") {
        expect(await link.count()).toBe(0);
        await page.goto(journey.baseUrl + "/my-work");
        await page.getByTestId("canonical-shell").waitFor();
        expect(await page.getByRole("region", { name: "جدول مواعيدي" }).count()).toBe(0);
        expect(await page.getByRole("region", { name: "أُحيلت إليك" }).count()).toBe(0);
        expect([...reads]).toEqual([]);
        continue;
      }
      await link.click();
      const schedule = page.getByRole("region", { name: "جدول مواعيدي" });
      const inbox = page.getByRole("region", { name: "أُحيلت إليك" });
      if (key === "calendar") {
        await schedule.getByText("مريض بعيد", { exact: true }).waitFor();
        expect(await schedule.innerText()).not.toContain("مريض الإحالة التجريبي");
        expect(await schedule.getByRole("link").count()).toBe(0);
        await schedule.getByRole("button", { name: "غدًا" }).click();
        await schedule.getByText("14:00").waitFor();
        expect(await schedule.innerText()).toContain("ملغاة: 1");
        expect(await inbox.count()).toBe(0);
        expect([...reads]).toEqual(["/api/appointments/mine"]);
      } else {
        await inbox.getByText("لا إحالات مفتوحة إليك.").waitFor();
        expect(await schedule.count()).toBe(0);
        expect([...reads]).toEqual(["/api/referrals/mine"]);
      }
    } finally { await context.close(); }
  }
}, 90_000);
