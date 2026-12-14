import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const checkout = { "visits.manage": true, "finance.invoices.view": true, "finance.payments.view": true,
  "finance.patient-ledger.view": true, "finance.payments.collect": true } as const;
const accounts = {
  owner: { username: "today-receipt-owner", display: "المالك التجريبي", role: "admin" },
  front: { username: "today-receipt-front", display: "الاستقبال", role: "reception", patientScope: "all", grants: { ...checkout, "finance.receipts.print-own": true } },
  other: { username: "today-receipt-other", display: "التحصيل بدون طباعة", role: "reception", patientScope: "all", grants: checkout },
  peer: { username: "today-receipt-peer", display: "استقبال آخر", role: "reception", patientScope: "all", grants: { ...checkout, "finance.receipts.print-own": true } },
} as const;

let journey: CanonicalJourney<keyof typeof accounts>;
let patientId = 0, invoiceId = 0, visitId = 0;

beforeAll(async () => {
  journey = await openCanonicalJourney({ portOffset: 182, accounts, ownerKey: "owner", async seed(db) {
    patientId = (await db.query("INSERT INTO patients(patient_number, full_name) VALUES ('SYN-TODAY-RECEIPT', 'تجربة طباعة الزيارة') RETURNING id")).rows[0].id;
    invoiceId = (await db.query("INSERT INTO invoices(invoice_number, patient_id, total_minor, discount_minor, base_currency, status, created_by) VALUES ('SYN-TODAY-INVOICE', $1, 12000, 0, 'YER', 'open', 'SYN') RETURNING id", [patientId])).rows[0].id;
    visitId = (await db.query("INSERT INTO visits(patient_name,patient_id,status,arrived_at,signed_at,signed_by,invoice_id) VALUES('تجربة طباعة الزيارة',$1,'done',NOW(),NOW(),'SYN',$2) RETURNING id", [patientId, invoiceId])).rows[0].id;
  } });
  const owner = await journey.login("owner");
  const open = await journey.api("/api/shifts", owner.cookie, { method: "POST", body: JSON.stringify({ opening: { YER: "0", SAR: "0", USD: "0" } }) });
  expect(open.status).toBe(201);
}, 300_000);

afterAll(async () => { await journey?.close(); }, 60_000);

it("keeps checkout without print rights, with no print action or payment on opening", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "other");
    await page.goto(`${journey.baseUrl}/patients/${patientId}?tab=today&checkoutVisit=${visitId}`);
    await page.getByRole("button", { name: "تحصيل دفعة", exact: true }).click({ timeout: 6000 });
    const dialog = page.getByRole("dialog", { name: "تحصيل دفعة", exact: true });
    await dialog.getByRole("button", { name: "سجّل الدفعة", exact: true }).waitFor({timeout: 5000});
    expect(await dialog.getByText(/واطبع/).count()).toBe(0);
    expect(await page.locator('a[href*="/print/receipt/"]').count()).toBe(0);
    expect((await journey.db.query("SELECT id FROM payments WHERE patient_id=$1", [patientId])).rows).toEqual([]);
  } finally { await context.close(); }
});

it("Today hands a signed invoice to reception; one payment opens only its own scoped and audited receipt", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  try {
    await context.addInitScript(() => { window.print = () => { document.body.dataset.dialog = "requested"; }; });
    const page = await context.newPage();
    await journey.browserLogin(page, "front");
    await page.goto(journey.baseUrl + "/");
    await page.getByRole("tab", { name: /التحصيل والخروج/ }).click();
    await page.getByRole("link", { name: `فتح تحصيل الزيارة #${visitId}` }).click();
    await page.getByRole("button", { name: "تحصيل وطباعة السند", exact: true }).click({timeout:6000});
    const dialog = page.getByRole("dialog", { name: "تحصيل دفعة", exact: true });
    const collected = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/payments", {timeout: 10000});
    await dialog.getByRole("button", { name: "سجّل الدفعة واطبع السند", exact: true }).click();
    const result = await collected;
    expect(result.status()).toBe(201);
    const payment = await result.json();
    const receipt = page.getByRole("link", { name: "طباعة سند الدفعة", exact: true });
    await receipt.waitFor({timeout:8000});
    expect(await receipt.getAttribute("href")).toBe(`/print/receipt/${payment.id}?patientId=${patientId}`);
    expect(await page.getByRole("button", { name: "تحصيل وطباعة السند", exact: true }).count()).toBe(0);
    const popup = context.waitForEvent("page");
    await receipt.click();
    const ticket = await popup;
    expect(await ticket.locator(".receipt-print-sheet").innerText()).toContain(payment.receiptNumber);
    const log = ticket.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/print-log");
    await ticket.getByRole("button", { name: "اطبع", exact: true }).click();
    expect(await (await log).json()).toEqual({previous: 0, reprint: false});
    const peer = await journey.login("peer");
    expect((await journey.api("/print/receipt/" + payment.id, peer.cookie)).status).toBe(404);
    const other = await journey.login("other");
    expect((await journey.api("/print/receipt/" + payment.id, other.cookie)).status).toBe(404);
    await page.reload();
    await page.getByText(/تم التحصيل — سند الاستحقاق سُجّل/).waitFor({timeout:7000});
    expect(await page.getByRole("button", { name: "تحصيل وطباعة السند", exact: true }).count()).toBe(0);
    expect((await journey.db.query("SELECT id,invoice_id,amount_minor::text FROM payments WHERE patient_id=$1", [patientId])).rows)
      .toEqual([{ id: payment.id, invoice_id: invoiceId, amount_minor: "12000" }]);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
});
