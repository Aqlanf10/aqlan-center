/** A single synthetic invoice from the directory through the drawer and reports.
 * Existing server authorization and calculation paths only. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const accounts = {
  owner: { username: "syn-pf-owner", role: "admin", display: "مالك الاختبار" },
  desk: { username: "syn-pf-desk", role: "reception", display: "استقبال الاختبار", patientScope: "all",
    grants: { "finance.patient-ledger.view": true, "finance.payments.collect": true, "finance.payments.view": true,
      "finance.receipts.print-own": true, "reports.financial.view": true } },
  doctor: { username: "syn-pf-clinician", role: "doctor", display: "طبيب الاختبار", doctor: true, patientScope: "own",
    grants: { "finance.commissions.view-own": true, "clinical.plans.view": true } },
  revenue: { username: "syn-pf-income", role: "accountant", display: "محاسب الإيرادات", grants: { "reports.financial.view": true } },
  accountant: { username: "syn-pf-total", role: "accountant", display: "محاسب الاختبار", grants: {
    "reports.financial.view": true, "finance.expenses.view": true, "finance.profits.view": true } },
} as const;

type Role = keyof typeof accounts;
let journey: CanonicalJourney<Role>;
let invoice: number;
const name = "اختبار ربط الحساب";
beforeAll(async () => {
  journey = await openCanonicalJourney({ portOffset: 286, accounts, ownerKey: "owner", async seed(db, _ids, parties) {
    const doctor = parties.doctor!;
    await db.query("UPDATE parties SET commission_percent=35 WHERE id=$1", [doctor]);
    const pid = (await db.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-PF-1',$1,$2) RETURNING id", [name, doctor])).rows[0].id;
    invoice = (await db.query("INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,status,created_by) VALUES('SYN-PF-INV',$1,10000,0,'YER','open','SYN') RETURNING id", [pid])).rows[0].id;
    await db.query("INSERT INTO invoice_items(invoice_id,doctor_id,description,quantity,unit_price_minor,total_minor) VALUES($1,$2,'خدمة اختبار',1,10000,10000)", [invoice, doctor]);
  } });
  const owner = await journey.login("owner");
  expect((await journey.api("/api/shifts", owner.cookie, { method: "POST", body: JSON.stringify({opening:{YER:"0",SAR:"0",USD:"0"}}) })).status).toBe(201);
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

async function login(role: Role) {
  const page = await journey.browser.newPage({ locale: "ar", viewport: {width:1280,height:900} });
  page.setDefaultTimeout(12_000);
  await journey.browserLogin(page, role);
  return page;
}
it("links one directory payment to its receipt, shift, commission detail, statement and financial projection", async () => {
  const desk = await login("desk");
  let receipt: string;
  try {
    expect(await desk.locator('a[href="/finance/reports"],a[href="/finance/commissions"]').count()).toBe(0);
    await desk.locator('a[href="/patients"]:visible').first().click();
    await desk.getByLabel("بحث عن مريض").fill("SYN-PF-1");
    await desk.getByText(name, {exact:true}).first().click();
    await desk.getByTestId("patient-tab-account").click();
    await desk.getByTestId("patient-account-collect").click();
    const form = desk.getByRole("dialog", {name:"تحصيل دفعة",exact:true});
    await form.getByLabel("فاتورة الهدف").selectOption(String(invoice));
    await form.getByLabel("المبلغ", {exact:true}).fill("10000");
    const saved = desk.waitForResponse(r => r.request().method()==="POST" && new URL(r.url()).pathname==="/api/payments");
    await form.getByRole("button", {name:"سجّل الدفعة",exact:true}).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const payment = await response.json();
    receipt = payment.receiptNumber;
    const ticket = desk.context().waitForEvent("page");
    await desk.getByRole("link", {name:"طباعة السند",exact:true}).click();
    const preview = await ticket;
    expect(new URL(preview.url()).pathname).toBe("/print/receipt/"+payment.id);
    expect(await preview.locator(".receipt-print-sheet").innerText()).toContain(receipt);
    await preview.close();
  } finally { await desk.close(); }
  for (const role of ["owner","doctor"] as const) {
    const page = await login(role);
    try {
      if (role === "owner") {
        await page.locator('a[href="/finance"]:visible').first().click();
        await page.getByTestId("canonical-shifts").getByText(receipt,{exact:true}).first().waitFor();
      }
      const summary = page.waitForResponse(r => new URL(r.url()).pathname==="/api/finance/commissions");
      await page.locator('a[href="/finance/commissions"]:visible').first().click();
      const result = await (await summary).json();
      expect(result.isPersonalOnly).toBe(role==="doctor");
      expect(result.rows).toContainEqual(expect.objectContaining({doctorId:journey.parties.doctor, currency:"YER", earnedMinor:3500}));
      await page.locator("main li").filter({hasText:"SYN طبيب الاختبار"}).first().waitFor();
      await page.getByRole("button",{name:/تفصيل العمولة/}).click();
      await page.locator("table").getByText("SYN-PF-INV").first().waitFor();
      if (role === "doctor") {
        expect(await page.locator('a[href="/finance/reports"]').count()).toBe(0);
        const popup = page.context().waitForEvent("page");
        await page.locator('a[href^="/print/commission-statement/"]').first().click();
        const statement = await popup;
        expect(await statement.locator(".cs-sheet").innerText()).toContain("SYN-PF-INV");
        await statement.close();
      }
    } finally { await page.close(); }
  }
  for (const role of ["owner","accountant","revenue"] as const) {
    const page = await login(role);
    try {
      const report = page.waitForResponse(r => new URL(r.url()).pathname==="/api/finance/report");
      await page.locator('a[href="/finance/reports"]:visible').first().click();
      const payload = await (await report).json();
      expect(payload.income).toMatchObject({count:1, baseTotalMinor:10000});
      const view=page.getByTestId("finance-report");
      await view.getByText("قُبض (مكافئ أساسي)",{exact:true}).waitFor();
      for (const item of ["finance-net","finance-expenses"]) {
        expect(await view.getByTestId(item).count()).toBe(role==="revenue"?0:1);
      }
      expect(Object.hasOwn(payload,"netMinor")).toBe(role!=="revenue");
      expect(Object.hasOwn(payload,"expenses")).toBe(role!=="revenue");
      if(role!=="owner") expect(await view.getByRole("button",{name:/اطبع|طباعة/}).count()).toBe(0);
    } finally { await page.close(); }
  }
  expect((await journey.db.query("SELECT count(*)::int AS n FROM payments WHERE invoice_id=$1",[invoice])).rows).toEqual([{n:1}]);
  expect(await journey.ddlLog()).toEqual([]);
}, 180_000);
