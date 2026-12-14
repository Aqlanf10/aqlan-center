import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

let journey: CanonicalJourney<"owner">;
let patientId: number;
beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 292,
    ownerKey: "owner",
    accounts: { owner: { username: "syn-daily-owner", role: "admin", display: "مالك الاختبار" } },
    async seed(db) {
      patientId = (await db.query("INSERT INTO patients(patient_number,full_name) VALUES('SYN-DAY','حساب الاختبار') RETURNING id")).rows[0].id;
      const shift = (await db.query("INSERT INTO cashier_shifts(opened_by,opened_at) VALUES('SYN','2026-04-01T00:00:00+03') RETURNING id")).rows[0].id;
      // Two YER invoices today, plus a payment on yesterday's SAR invoice.
      for (const [number, currency, day, amount] of [
        ["OLD", "SAR", "01", 5000], ["NEW1", "YER", "02", 8000], ["NEW2", "YER", "02", 2000],
      ] as const) {
        const invoice = (await db.query(
          "INSERT INTO invoices(invoice_number,patient_id,total_minor,discount_minor,base_currency,status,created_by,created_at) VALUES($1,$2,$3,0,$4,'open','SYN',$5) RETURNING id",
          [number, patientId, amount, currency, `2026-04-${day}T08:00:00+03`])).rows[0].id;
        await db.query("INSERT INTO invoice_items(invoice_id,description,quantity,unit_price_minor,total_minor) VALUES($1,'خدمة اختبار',1,$2,$2)", [invoice, amount]);
        if (number === "NEW2") continue;
        const sar = currency === "SAR";
        await db.query(
          `INSERT INTO payments(receipt_number,patient_id,invoice_id,shift_id,amount_minor,currency,exchange_rate,base_amount_minor,created_at,created_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'2026-04-02T10:00:00+03','SYN')`,
          ["SYN-" + number, patientId, invoice, shift, sar ? 1250 : 3000, currency, sar ? 140 : 1, sar ? 1750 : 3000]);
      }
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("keeps collections without a same-currency invoice alongside other currencies' invoices", async () => {
  const owner = await journey.login("owner");
  const response = await journey.api("/api/reports?report=daily&preset=custom&from=2026-04-02&to=2026-04-02", owner.cookie);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect(result.kpis).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "collected", currency: "YER", minor: 3000 }),
    expect.objectContaining({ key: "collected-SAR", currency: "SAR", minor: 1250 }),
  ]));
  expect(result.rows.filter((row: { currency: string }) => row.currency === "SAR")).toMatchObject([
    { patientId, paidMinor: 1250, totalMinor: 0, discountMinor: 0, remainingMinor: 3750 },
  ]);
  const yer = result.rows.filter((row: { currency: string }) => row.currency === "YER");
  expect(yer).toHaveLength(2);
  expect(yer.map((row: { paidMinor: number }) => row.paidMinor)).toEqual([3000, 0]);
  expect(result.rows).toHaveLength(3);
  expect(await journey.ddlLog()).toEqual([]);
}, 30_000);
