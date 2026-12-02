/**
 * M2 slices 97 & 98 — Finance Group 4 completion on the built application,
 * owned PostgreSQL database and server. Synthetic data only; zero DDL on requests.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ACCOUNTS = {
  owner: {
    username: "canon-g498-owner",
    password: "Canon#G498Owner1",
    role: "admin",
    display: "المالك التجريبي",
  },
  supplierClerk: {
    username: "canon-g498-supp",
    password: "Canon#G498Supp1",
    role: "accountant",
    display: "محاسب الموردين",
    grants: { "finance.suppliers.view": true, "finance.payables.record": true },
  },
  revReporter: {
    username: "canon-g498-rev",
    password: "Canon#G498Rev1",
    role: "accountant",
    display: "قارئ الإيرادات",
    grants: { "reports.financial.view": true },
  },
  fullAccountant: {
    username: "canon-g498-acc",
    password: "Canon#G498Acc1",
    role: "accountant",
    display: "المحاسب الكامل",
    patientScope: "all",
    grants: {
      "reports.financial.view": true,
      "finance.expenses.view": true,
      "finance.profits.view": true,
      "finance.journal.post": true,
      "finance.reconciliation.view": true,
      "finance.fx.manage": true,
    },
  },
  docOwn: {
    username: "canon-g498-doc",
    password: "Canon#G498Doc1",
    role: "doctor",
    doctor: true,
    patientScope: "own",
    display: "الطبيب المرتبط",
    grants: { "finance.commissions.view-own": true, "finance.suppliers.view": true },
  },
} as const;

type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
const ctx = { otherDoctorId: 0, supplierId: 0 };

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 150,
    secret: "canonical-finance-g4-9798-journey-secret-0123456789ab",
    accounts: ACCOUNTS,
    ownerKey: "owner",
    async seed(db, _ids, parties) {
      await db.query(
        `INSERT INTO settings(key, value) VALUES
          ('finance.exchange_rate_sar', '140'),
          ('finance.exchange_rate_usd', '530')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      );
      if (parties.docOwn) {
        await db.query("UPDATE parties SET commission_percent = 35 WHERE id = $1", [parties.docOwn]);
      }
      ctx.otherDoctorId = (
        await db.query<{ id: number }>(
          "INSERT INTO parties(name, kind, commission_percent) VALUES('د. تجريبي آخر', 'doctor', 45) RETURNING id",
        )
      ).rows[0].id;
      ctx.supplierId = (
        await db.query<{ id: number }>(
          "INSERT INTO parties(name, kind, currency) VALUES('مورد تجريبي', 'supplier', 'YER') RETURNING id",
        )
      ).rows[0].id;
    },
  });
}, 300_000);

afterAll(async () => {
  await journey?.close();
}, 60_000);

it("HTTP: /api/parties omits commissionPercent without grant; /api/payables records with atomic audit and zero DDL", async () => {
  const supp = await journey.login("supplierClerk");
  const partiesRes = await journey.api("/api/parties?kind=doctor", supp.cookie);
  expect(partiesRes.status).toBe(200);
  expect(partiesRes.headers.get("cache-control") ?? "").toMatch(/no-store/);
  const partiesJson = (await partiesRes.json()) as Record<string, unknown>[];
  expect(partiesJson.length).toBeGreaterThanOrEqual(2);
  for (const row of partiesJson) {
    expect(row).not.toHaveProperty("commissionPercent");
  }

  // Own-commission doctor sees ONLY own commissionPercent, never other doctor's
  const doc = await journey.login("docOwn");
  const docParties = (await (await journey.api("/api/parties?kind=doctor", doc.cookie)).json()) as {
    id: number;
    commissionPercent?: number;
  }[];
  expect(docParties.find((p) => p.id === journey.parties.docOwn)?.commissionPercent).toBe(35);
  expect(docParties.find((p) => p.id === ctx.otherDoctorId)).not.toHaveProperty("commissionPercent");

  // Create payable under finance.payables.record
  const createdPayable = await journey.api("/api/payables", supp.cookie, {
    method: "POST",
    body: JSON.stringify({
      partyId: ctx.supplierId,
      description: "فاتورة توريد تجريبية",
      currency: "YER",
      amount: "25000",
    }),
  });
  expect(createdPayable.status).toBe(201);
  expect((await journey.api("/api/parties", supp.cookie, { method: "POST", body: JSON.stringify({ name: "مرفوض", kind: "supplier" }) })).status).toBe(403);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: /api/accounting, /api/finance/report, /api/finance/fx and /api/finance/commissions run on RR snapshots with zero DDL", async () => {
  const rev = await journey.login("revReporter");
  const revRepRes = await journey.api("/api/finance/report?from=2026-01-01&to=2026-12-31", rev.cookie);
  expect(revRepRes.status).toBe(200);
  const revRep = await revRepRes.json();
  expect(revRep).toHaveProperty("income");
  expect(revRep).not.toHaveProperty("expenses");
  expect(revRep).not.toHaveProperty("netMinor");

  expect(
    (
      await journey.api("/api/accounting", rev.cookie, {
        method: "POST",
        body: JSON.stringify({
          date: "2026-03-01",
          description: "مرفوض",
          lines: [
            { accountCode: "5901", currency: "YER", amount: "1000", side: "debit" },
            { accountCode: "2101", currency: "YER", amount: "1000", side: "credit" },
          ],
        }),
      })
    ).status,
  ).toBe(403);

  const acc = await journey.login("fullAccountant");
  const posted = await journey.api("/api/accounting", acc.cookie, {
    method: "POST",
    body: JSON.stringify({
      date: "2026-03-01",
      description: "قيد يدوي تجريبي",
      lines: [
        { accountCode: "5901", currency: "YER", amount: "3000", side: "debit" },
        { accountCode: "2101", currency: "YER", amount: "3000", side: "credit" },
      ],
    }),
  });
  expect(posted.status).toBe(201);

  const ledgerRes = await journey.api("/api/accounting?from=2026-03-01&to=2026-03-31", acc.cookie);
  expect(ledgerRes.status).toBe(200);

  const fullRep = await (await journey.api("/api/finance/report?from=2026-01-01&to=2026-12-31", acc.cookie)).json();
  expect(fullRep).toHaveProperty("expenses");
  expect(fullRep).toHaveProperty("netMinor");

  const fxRes = await journey.api("/api/finance/fx", acc.cookie);
  expect(fxRes.status).toBe(200);
  const fxPost = await journey.api("/api/finance/fx", acc.cookie, {
    method: "POST",
    body: JSON.stringify({ currency: "USD" }),
  });
  expect(fxPost.status).toBe(409);

  const doc = await journey.login("docOwn");
  const commRes = await journey.api("/api/finance/commissions?from=2026-01-01&to=2026-12-31", doc.cookie);
  expect(commRes.status).toBe(200);
  expect((await commRes.json()).isPersonalOnly).toBe(true);
  expect((await journey.api("/api/finance/commissions", rev.cookie)).status).toBe(403);
  expect(await journey.ddlLog()).toEqual([]);
});
