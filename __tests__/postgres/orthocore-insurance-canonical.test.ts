/**
 * OrthoCore & Insurance Canonical Acceptance — Real PostgreSQL 18 verification:
 *   1. Multi-currency Insurance company management, invoice approval (Dr Insurer Receivable / Cr Patient AR),
 *      cash settlement open-shift enforcement, transfer settlement, and per-currency receivables statement.
 *   2. OrthoCore canonical workspace hydration, patientScope ('own' vs 'all') isolation,
 *      financialReference redaction without `finance.invoices.view`, and adjustment draft/lock/reopen governance.
 *   3. OrthoCore privacy presets, blind-entry assistant write isolation (no clinical readback),
 *      and sovereign-owner protection on OWNER_ONLY_PERMISSIONS.
 * Synthetic data only.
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
vi.stubEnv("SESSION_SECRET", "synthetic-orthocore-insurance-canonical-secret-2026");

const db = await import("../../lib/db");
const insRoutes = await import("../../lib/canonical-insurance");
const orthoRoutes = await import("../../lib/canonical-orthocore");

const ACCOUNTS = {
  owner: { username: "SYN-OI-OWNER", role: "admin" },
  orthoDoctorOwn: {
    username: "SYN-OI-DOC-OWN",
    role: "doctor",
    doctor: true,
    patientScope: "own",
    grants: {
      "clinical.ortho.view": true,
      "clinical.ortho.edit": true,
    },
  },
  blindAssistant: {
    username: "SYN-OI-BLIND-AST",
    role: "assistant",
    patientScope: "all",
    grants: {
      "clinical.ortho.view": true,
      "clinical.ortho.edit": true,
    },
  },
  frontDeskBilling: {
    username: "SYN-OI-BILLING",
    role: "reception",
    patientScope: "all",
    grants: {
      "finance.invoices.view": true,
      "finance.invoices.create": true,
      "finance.payments.collect": true,
    },
  },
  paymentDoctor:{username:"SYN-OI-PAYMENT-OWN",role:"doctor",doctor:true,patientScope:"own",grants:{"finance.payments.view":true}},
  invoiceDoctor: {username:"SYN-OI-INVOICE-OWN",role:"doctor",doctor:true,patientScope:"own",grants:{"finance.invoices.view":true}},
  ownInsuranceWriter: {username:"SYN-OI-INS-WRITER",role:"doctor",doctor:true,patientScope:"own",grants:{
    "reports.financial.view":true,"finance.invoices.view":true,"finance.invoices.cancel":true,"finance.payments.view":true,"finance.payments.collect":true,"finance.payments.refund":true,
  }},
  companyManager: {username:"SYN-OI-COMPANY-MGR",role:"accountant",patientScope:"all",grants:{"reports.financial.view":true,"finance.parties.manage":true}},
  financeReporter: {
    username: "SYN-OI-FIN-REP",
    role: "accountant",
    patientScope: "none",
    grants: {
      "reports.financial.view": true,
    },
  },
  delegatedAdmin: {
    username: "SYN-OI-DEL-ADMIN",
    role: "admin",
    patientScope: "all",
    grants: {
      "staff.view": true,
      "staff.permissions.edit": true,
    },
  },
} as const;

type Key = keyof typeof ACCOUNTS;
let fx: CanonicalInventoryDatabase<Key>;

async function asActor<T>(key: Key, fn: () => Promise<T>): Promise<T> {
  activeEnvelope = { kind: "canonical", handle: await fx.session(key) };
  try {
    return await fn();
  } finally {
    activeEnvelope = { kind: "denied" };
  }
}

function jsonReq(url: string, method: string, body?: unknown, headers?: Record<string, string>): Request {
  return new Request(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...(headers ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeAll(async () => {
  fx = await openCanonicalInventoryDatabase(db, ACCOUNTS, "owner");
}, 180_000);

afterAll(async () => {
  await fx?.close();
}, 60_000);

describe("Canonical Insurance & OrthoCore acceptance on PostgreSQL 18", () => {
  it("enforces multi-currency insurance approvals, open-shift cash guard, and per-currency receivables", async () => {
    // Non-manager cannot create an insurance company
    const deniedCreate = await asActor("frontDeskBilling", () =>
      insRoutes.canonicalInsuranceCompaniesPost(
        jsonReq("http://localhost/api/insurance/companies", "POST", {
          name: "SYN شركة مرفوضة",
          defaultCurrency: "USD",
        }),
      ),
    );
    expect(deniedCreate?.status).toBe(403);

    // Owner creates USD insurer
    const createdCompanyRes = await asActor("owner", () =>
      insRoutes.canonicalInsuranceCompaniesPost(
        jsonReq("http://localhost/api/insurance/companies", "POST", {
          name: "SYN المتحدة للتأمين الطبي",
          code: "SYN-USD-INS",
          defaultCurrency: "USD",
          defaultCoveragePercent: 80,
          receivableAccountCode: "1202",
          settlementAssetAccountCode: "1111",
        }),
      ),
    );
    expect(createdCompanyRes?.status).toBe(201);
    const { company } = (await createdCompanyRes!.json()) as { company: { id: number } };

    // Create synthetic patient and USD invoice ($500.00 = 50_000 minor)
    const patient = await db.createPatient({
      fullName: "SYN مريض تأمين دولاري",
      phone: "770001122",
      altPhone: null,
      gender: "male",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });
    const { rows: [invRow] } = await fx.pool.query<{ id: number }>(
      `INSERT INTO invoices (invoice_number, patient_id, base_currency, discount_minor, total_minor, status, created_by)
       VALUES ('SYN-INV-USD-1', $1, 'USD', 0, 50000, 'open', 'SYN-OI-OWNER')
       RETURNING id`,
      [patient.id],
    );

    // Record $400.00 USD insurance approval with idempotency key
    const approvalReq = () =>
      jsonReq(
        "http://localhost/api/insurance/approvals",
        "POST",
        {
          insuranceCompanyId: company.id,
          invoiceId: invRow.id,
          approvalNumber: "SYN-APR-001",
          approvalDate: "2026-12-01",
          approvedMinor: 40000,
          currency: "USD",
        },
        { "idempotency-key": "syn-ins-apr-key-1" },
      );

    const aprRes1 = await asActor("frontDeskBilling", () =>
      insRoutes.canonicalInsuranceApprovalsPost(approvalReq()),
    );
    expect(aprRes1?.status).toBe(201);
    const aprBody1 = (await aprRes1!.json()) as {
      approval: { id: number; approvedMinor: number; insurerRemainingMinor: number };
      replayed: boolean;
    };
    expect(aprBody1.replayed).toBe(false);
    expect(aprBody1.approval.approvedMinor).toBe(40000);
    expect(aprBody1.approval.insurerRemainingMinor).toBe(40000);

    // Idempotent replay returns 200 without duplicating journal entries
    const aprRes2 = await asActor("frontDeskBilling", () =>
      insRoutes.canonicalInsuranceApprovalsPost(approvalReq()),
    );
    expect(aprRes2?.status).toBe(200);
    expect(((await aprRes2!.json()) as { replayed: boolean }).replayed).toBe(true);

    // Cash insurer settlement WITHOUT an open shift must fail with 409 open_shift_required
    const cashNoShift = await asActor("frontDeskBilling", () =>
      insRoutes.canonicalInsurancePaymentsPost(
        jsonReq("http://localhost/api/insurance/payments", "POST", {
          approvalId: aprBody1.approval.id,
          kind: "payment",
          amountMinor: 15000,
          currency: "USD",
          method: "cash",
          paymentDate: "2026-12-02",
        }),
      ),
    );
    expect(cashNoShift?.status).toBe(409);
    expect(((await cashNoShift!.json()) as { code: string }).code).toBe("open_shift_required");

    // Bank transfer settlement ($250.00 USD) succeeds without cashier shift
    const transferPay = await asActor("frontDeskBilling", () =>
      insRoutes.canonicalInsurancePaymentsPost(
        jsonReq(
          "http://localhost/api/insurance/payments",
          "POST",
          {
            approvalId: aprBody1.approval.id,
            kind: "payment",
            amountMinor: 25000,
            currency: "USD",
            method: "transfer",
            paymentDate: "2026-12-02",
            referenceNumber: "SYN-WIRE-9001",
          },
          { "idempotency-key": "syn-ins-pay-key-1" },
        ),
      ),
    );
    expect(transferPay?.status).toBe(201);

    // Receivables statement read under reports.financial.view shows exact USD remaining ($150.00 = 15_000 minor)
    const recRes = await asActor("financeReporter", () =>
      insRoutes.canonicalInsuranceReceivablesGet(
        new Request(`http://localhost/api/insurance/receivables?companyId=${company.id}&currency=USD`),
      ),
    );
    expect(recRes?.status).toBe(200);
    const recBody = (await recRes!.json()) as {
      totalsByCurrency: Array<{ currency: string; approvedMinor: number; netCollectedMinor: number; remainingMinor: number }>;
    };
    const usdSummary = recBody.totalsByCurrency.find((t) => t.currency === "USD");
    expect(usdSummary).toMatchObject({
      currency: "USD",
      approvedMinor: 40000,
      netCollectedMinor: 25000,
      remainingMinor: 15000,
    });
    expect(recRes?.headers.get("cache-control")).toContain("no-store");
    expect(recBody).toMatchObject({actionAccess:{collectApprovalIds:[],voidApprovalIds:[],refundPaymentIds:[]}});
    const statementReq=()=>new Request(`http://localhost/api/insurance/receivables?companyId=${company.id}&currency=USD`);
    for(const actor of ["invoiceDoctor","frontDeskBilling","delegatedAdmin"] as const){
      const denied=await asActor(actor,()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
      expect(denied?.status).toBe(403);expect(denied?.headers.get("cache-control")).toContain("no-store");
      const body=await denied!.json();expect(body).not.toHaveProperty("statements");expect(body).not.toHaveProperty("totalsByCurrency");
    }
    const manager=await asActor("companyManager",()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
    expect(manager?.status).toBe(200);expect(await manager!.json()).toMatchObject({actionAccess:{collectApprovalIds:[],voidApprovalIds:[],refundPaymentIds:[]}});
    const outside=await asActor("ownInsuranceWriter",()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
    expect(outside?.status).toBe(200);expect(await outside!.json()).toMatchObject({actionAccess:{collectApprovalIds:[],voidApprovalIds:[],refundPaymentIds:[]}});
    await fx.pool.query("UPDATE patients SET primary_doctor_id=$1 WHERE id=$2",[fx.parties.ownInsuranceWriter,patient.id]);
    const payId=(await transferPay!.json()).payment.id;
    const inside=await asActor("ownInsuranceWriter",()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
    expect(inside?.status).toBe(200);
    expect(await inside!.json()).toMatchObject({actionAccess:{collectApprovalIds:[aprBody1.approval.id],voidApprovalIds:[],refundPaymentIds:[payId]}});
    // The unpaid approval is separately voidable, not its already-collected sibling.
    const otherInvoice=(await fx.pool.query<{id:number}>(`INSERT INTO invoices(invoice_number,patient_id,base_currency,discount_minor,total_minor,status,created_by)
      VALUES('SYN-INV-USD-UNPAID',$1,'USD',0,10000,'open','SYN-OI-OWNER') RETURNING id`,[patient.id])).rows[0].id;
    const unpaid=await asActor("frontDeskBilling",()=>insRoutes.canonicalInsuranceApprovalsPost(jsonReq("http://localhost/api/insurance/approvals","POST",{insuranceCompanyId:company.id,invoiceId:otherInvoice,approvalNumber:"SYN-APR-UNPAID",approvalDate:"2026-12-01",approvedMinor:10000,currency:"USD"},{"idempotency-key":"syn-ins-apr-unpaid"})));
    expect(unpaid?.status).toBe(201);
    const unpaidId=(await unpaid!.json()).approval.id;
    const insideBoth=await asActor("ownInsuranceWriter",()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
    const actionAccess=(await insideBoth!.json()).actionAccess;
    expect(actionAccess.collectApprovalIds.sort((a:number,b:number)=>a-b)).toEqual([aprBody1.approval.id,unpaidId].sort((a,b)=>a-b));
    expect(actionAccess.voidApprovalIds).toEqual([unpaidId]);expect(actionAccess.refundPaymentIds).toEqual([payId]);
    const refunded=await asActor("ownInsuranceWriter",()=>insRoutes.canonicalInsurancePaymentsPost(jsonReq("http://localhost/api/insurance/payments","POST",{
      approvalId:aprBody1.approval.id,kind:"refund",reversalOfId:payId,amountMinor:25000,currency:"USD",method:"transfer",paymentDate:"2026-12-03",
    },{"idempotency-key":"syn-ins-fully-refunded"})));
    expect(refunded?.status).toBe(201);
    const afterRefund=await asActor("ownInsuranceWriter",()=>insRoutes.canonicalInsuranceReceivablesGet(statementReq()));
    const afterAccess=(await afterRefund!.json()).actionAccess;
    expect(afterAccess.refundPaymentIds).toEqual([]);
    expect(afterAccess.voidApprovalIds.sort((a:number,b:number)=>a-b)).toEqual([aprBody1.approval.id,unpaidId].sort((a,b)=>a-b));
    // Two distinct patients: the physician's own receipts may be filtered, but
    // malformed or duplicated record IDs cannot erase the SQL patient boundary.
    await fx.pool.query("UPDATE patients SET primary_doctor_id=$1 WHERE id=$2",[fx.parties.paymentDoctor,patient.id]);
    const outsider=await db.createPatient({fullName:"SYN outside payment patient",phone:"770001123",altPhone:null,gender:"male",birthYear:null,address:null,medicalAlert:null,note:null});
    const outsideInvoice=(await fx.pool.query<{id:number}>(`INSERT INTO invoices(invoice_number,patient_id,base_currency,discount_minor,total_minor,status,created_by)
      VALUES('SYN-INV-USD-OUTSIDE',$1,'USD',0,40000,'open','SYN-OI-OWNER') RETURNING id`,[outsider.id])).rows[0].id;
    const outsideApproval=await asActor("frontDeskBilling",()=>insRoutes.canonicalInsuranceApprovalsPost(jsonReq("http://localhost/api/insurance/approvals","POST",{insuranceCompanyId:company.id,invoiceId:outsideInvoice,approvalNumber:"SYN-APR-OUTSIDE",approvalDate:"2026-12-01",approvedMinor:20000,currency:"USD"},{"idempotency-key":"syn-ins-approval-outside"})));
    expect(outsideApproval?.status).toBe(201);
    const outsideApprovalId=(await outsideApproval!.json()).approval.id;
    const outsidePayment=await asActor("frontDeskBilling",()=>insRoutes.canonicalInsurancePaymentsPost(jsonReq("http://localhost/api/insurance/payments","POST",{approvalId:outsideApprovalId,kind:"payment",amountMinor:10000,currency:"USD",method:"transfer",paymentDate:"2026-12-02"},{"idempotency-key":"syn-ins-payment-outside"})));
    expect(outsidePayment?.status).toBe(201);
    const getPayments=async(actor:Key,query="")=>asActor(actor,()=>insRoutes.canonicalInsurancePaymentsGet(new Request("http://localhost/api/insurance/payments"+query)));
    for(const query of ["?invoiceId=-1","?approvalId=1.5","?invoiceId=0","?invoiceId=abc","?approvalId=","?invoiceId=2147483648","?invoiceId=1&invoiceId=2","?currency=XXX","?companyId=-4","?unknown=1"]){
      for(const actor of ["paymentDoctor","financeReporter"] as const){
        const refused=await getPayments(actor,query);expect(refused?.status).toBe(400);expect(refused?.headers.get("cache-control")).toContain("no-store");expect(await refused!.json()).not.toHaveProperty("payments");
      }
    }
    const noFilter=await getPayments("paymentDoctor");expect(noFilter?.status).toBe(403);expect(noFilter?.headers.get("cache-control")).toContain("no-store");
    for(const query of [`?invoiceId=${outsideInvoice}`,`?approvalId=${outsideApprovalId}`,`?invoiceId=${invRow.id}&approvalId=${outsideApprovalId}`]){
      const refused=await getPayments("paymentDoctor",query);expect(refused?.status).toBe(404);expect(await refused!.json()).not.toHaveProperty("payments");
    }
    for(const query of [`?invoiceId=${invRow.id}`,`?approvalId=${aprBody1.approval.id}`]){
      const own=await getPayments("paymentDoctor",query);expect(own?.status).toBe(200);
      const payments=(await own!.json()).payments;expect(payments).toHaveLength(2);expect(payments.every((p:{patientId:number})=>p.patientId===patient.id)).toBe(true);
    }
    const all=await getPayments("financeReporter");expect(all?.status).toBe(200);
    expect(new Set((await all!.json()).payments.map((p:{patientId:number})=>p.patientId))).toEqual(new Set([patient.id,outsider.id]));


  });

  it("enforces OrthoCore patientScope, financial redaction, adjustment lock/reopen, and blind-entry assistant isolation", async () => {
    const docPartyId = fx.parties.orthoDoctorOwn!;

    const patientOwn = await db.createPatient({
      fullName: "SYN مريض تقويم ضمن النطاق",
      phone: "770002233",
      altPhone: null,
      gender: "female",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });
    const patientOther = await db.createPatient({
      fullName: "SYN مريض تقويم خارج النطاق",
      phone: "770003344",
      altPhone: null,
      gender: "male",
      birthYear: null,
      address: null,
      medicalAlert: null,
      note: null,
    });

    // Bind patientOwn to orthoDoctorOwn's party via an appointment so patientInDoctorScopeWith holds
    await fx.pool.query(
      `INSERT INTO appointments (patient_id, doctor_id, scheduled_date, scheduled_time, duration_minutes, status)
       VALUES ($1, $2, '2026-12-02', '09:00', 30, 'booked')`,
      [patientOwn.id, docPartyId],
    );

    const { rows: [caseOwn] } = await fx.pool.query<{ id: number }>(
      `INSERT INTO ortho_cases (patient_id, appliance, arches, slot, status, phase, start_date, planned_months, responsible_doctor_id, created_by)
       VALUES ($1, 'fixed_metal', 'both', '022', 'active', 'leveling', '2026-12-01', 18, $2, 'SYN-OI-OWNER')
       RETURNING id`,
      [patientOwn.id, docPartyId],
    );
    const { rows: [caseOther] } = await fx.pool.query<{ id: number }>(
      `INSERT INTO ortho_cases (patient_id, appliance, arches, slot, status, phase, start_date, planned_months, created_by)
       VALUES ($1, 'clear_aligners', 'both', 'none', 'active', 'leveling', '2026-12-01', 12, 'SYN-OI-OWNER')
       RETURNING id`,
      [patientOther.id],
    );

    // Issue an invoice on patientOwn so financial data exists in DB
    await fx.pool.query(
      `INSERT INTO invoices (invoice_number, patient_id, base_currency, discount_minor, total_minor, status, created_by)
       VALUES ('SYN-ORT-INV-1', $1, 'YER', 0, 120000, 'open', 'SYN-OI-OWNER')`,
      [patientOwn.id],
    );

    // Scoped doctor reads own patient's OrthoCore workspace -> 200, but financialReference is omitted (no finance.invoices.view)
    const ownWsRes = await asActor("orthoDoctorOwn", () =>
      orthoRoutes.canonicalOrthoWorkspaceGet(String(caseOwn.id)),
    );
    expect(ownWsRes?.status).toBe(200);
    const ownWsBody = (await ownWsRes!.json()) as {
      caseId: number;
      workspace: { financialReference?: unknown };
    };
    expect(ownWsBody.caseId).toBe(caseOwn.id);
    expect(ownWsBody.workspace.financialReference).toBeUndefined();

    // Scoped doctor cannot read outside patient's OrthoCore workspace -> 404
    const otherWsRes = await asActor("orthoDoctorOwn", () =>
      orthoRoutes.canonicalOrthoWorkspaceGet(String(caseOther.id)),
    );
    expect(otherWsRes?.status).toBe(404);

    // Scoped doctor creates idempotent draft adjustment
    const draftRes = await asActor("orthoDoctorOwn", () =>
      orthoRoutes.canonicalOrthoAdjustmentDraftPost(
        jsonReq(`http://localhost/api/ortho/${caseOwn.id}/adjustments/draft`, "POST", {
          clientRequestKey: "syn-draft-adj-1",
          doneOn: "2026-12-02",
          phase: "leveling",
        }),
        String(caseOwn.id),
      ),
    );
    expect(draftRes?.status).toBe(201);
    const { adjustmentId } = (await draftRes!.json()) as { adjustmentId: number };

    // Scoped doctor approves & locks adjustment -> 200, then cannot reopen without owner/explicit reopen grant -> 403
    const lockRes = await asActor("orthoDoctorOwn", () =>
      orthoRoutes.canonicalOrthoAdjustmentApprovalPost(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/approval`, "POST", {
          action: "approve",
        }),
        String(adjustmentId),
      ),
    );
    expect(lockRes?.status).toBe(200);

    const deniedReopen = await asActor("orthoDoctorOwn", () =>
      orthoRoutes.canonicalOrthoAdjustmentApprovalPost(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/approval`, "POST", {
          action: "reopen",
          reason: "تصحيح ملاحظة سريرية",
        }),
        String(adjustmentId),
      ),
    );
    expect(deniedReopen?.status).toBe(403);

    // Sovereign owner reopens locked adjustment with reason -> 200
    const ownerReopen = await asActor("owner", () =>
      orthoRoutes.canonicalOrthoAdjustmentApprovalPost(
        jsonReq(`http://localhost/api/ortho/adjustments/${adjustmentId}/approval`, "POST", {
          action: "reopen",
          reason: "اعتماد إعادة فتح من المالك للمراجعة",
        }),
        String(adjustmentId),
      ),
    );
    expect(ownerReopen?.status).toBe(200);

    // Non-owner delegated admin cannot grant OWNER_ONLY_PERMISSIONS (`ortho.records.reopen_approved`)
    const nonOwnerRule = await asActor("delegatedAdmin", () =>
      orthoRoutes.canonicalOrthoPrivacyRulesPost(
        jsonReq("http://localhost/api/settings/ortho-privacy/rules", "POST", {
          subjectType: "user",
          subjectKey: String(fx.ids.orthoDoctorOwn),
          permissionKey: "ortho.records.reopen_approved",
          effect: "allow",
          scopeType: "global",
          reason: "محاولة منح صلاحية مالك سيادية",
        }),
      ),
    );
    expect(nonOwnerRule?.status).toBe(403);

    // Owner applies `blind_photo_assistant` preset to blindAssistant user
    const presetRes = await asActor("owner", () =>
      orthoRoutes.canonicalOrthoPrivacyPresetsPost(
        jsonReq("http://localhost/api/settings/ortho-privacy/presets", "POST", {
          subjectType: "user",
          subjectKey: String(fx.ids.blindAssistant),
          preset: "blind_photo_assistant",
          reason: "تفعيل وضع الإدخال الأعمى للمساعد",
        }),
      ),
    );
    expect(presetRes?.status).toBe(200);

    // Blind assistant cannot mutate diagnosis, can submit blind session draft, and receives zero workspace readback
    const deniedDiag = await asActor("blindAssistant", () =>
      orthoRoutes.canonicalOrthoWorkspacePut(
        jsonReq(`http://localhost/api/ortho/${caseOwn.id}/workspace`, "PUT", {
          command: "update_diagnosis",
          workspace: ownWsBody.workspace,
        }),
        String(caseOwn.id),
      ),
    );
    expect(deniedDiag?.status).toBe(403);

    const blindSave = await asActor("blindAssistant", () =>
      orthoRoutes.canonicalOrthoWorkspacePut(
        jsonReq(`http://localhost/api/ortho/${caseOwn.id}/workspace`, "PUT", {
          command: "blind_entry_session",
          sessionEntry: {
            id: `blind-${Date.now()}`,
            visitNumber: 2,
            date: "2026-12-02",
            clinician: "SYN-OI-BLIND-AST",
            visitType: "routine",
            progressNotes: "SYN جلسة إدخال أعمى",
            proceduresDone: "رفع صور كرسي",
            archwireUpper: "0.014 NiTi",
            archwireLower: "0.014 NiTi",
            alignerStage: "",
            activationDetails: "",
            elasticsInstructed: "",
            cooperationLevel: "good",
            symptomsOrBreakages: "",
            changesFromPrevious: "",
            nextVisitPlan: "",
            suggestedNextDate: "2026-12-30",
            photoIds: [],
            status: "draft",
            isDraft: true,
          },
        }),
        String(caseOwn.id),
      ),
    );
    expect(blindSave?.status).toBe(200);
    const blindBody = (await blindSave!.json()) as {
      ok: boolean;
      blindEntrySaved: boolean;
      workspace?: unknown;
    };
    expect(blindBody.ok).toBe(true);
    expect(blindBody.blindEntrySaved).toBe(true);
    expect(blindBody.workspace).toBeUndefined();
  });
});

it("over 500 insurer approvals and receipts: exact complete native-currency totals, independent stable pages, and no hidden refund eligibility",async()=>{
  const getReport=(query:string="",actor:Key="financeReporter")=>asActor(actor,()=>insRoutes.canonicalInsuranceReceivablesGet(new Request("http://localhost/api/insurance/receivables"+query)));
  const baseline=await (await getReport())!.json();
  const company=(await fx.pool.query<{id:number}>(`INSERT INTO insurance_companies(name,code,default_currency,created_by) VALUES('SYN pagination insurer','SYN-PAGE-U','USD','synthetic') RETURNING id`)).rows[0].id;
  const patient=(await fx.pool.query<{id:number}>(`INSERT INTO patients(patient_number,full_name) VALUES('SYN-PAGE-P','SYN page patient') RETURNING id`)).rows[0].id;
  for(const [currency,n,approved,paid] of [["USD",505,100,40],["SAR",2,600,200]] as const){
    await fx.pool.query(`WITH inserted AS (
      INSERT INTO invoices(invoice_number,patient_id,base_currency,discount_minor,total_minor,status,created_by)
      SELECT 'SYN-PAGE-'||$1||'-'||g,$2,$1,0,$3,'open','synthetic' FROM generate_series(1,$4::int) g RETURNING id,invoice_number
    ) INSERT INTO insurance_approvals(insurance_company_id,insurer_name_snapshot,patient_id,invoice_id,approval_number,approval_date,approved_minor,currency,recorded_by)
       SELECT $5,'SYN pagination insurer',$2,id,'APR-'||invoice_number,'2026-01-01',$3,$1,'synthetic' FROM inserted`,[currency,patient,approved,n,company]);
    await fx.pool.query(`INSERT INTO insurance_payments(receipt_number,insurance_company_id,approval_id,invoice_id,patient_id,kind,amount_minor,currency,method,payment_date,recorded_by)
      SELECT 'SYN-PAGE-REC-'||id,insurance_company_id,id,invoice_id,patient_id,'payment',$3,currency,'transfer','2026-01-01','synthetic'
      FROM insurance_approvals WHERE insurance_company_id=$1 AND currency=$2 ORDER BY id`,[company,currency,paid]);
  }
  const oldest=(await fx.pool.query<{id:number}>(`SELECT id FROM insurance_payments WHERE insurance_company_id=$1 AND currency='USD' ORDER BY id LIMIT 1`,[company])).rows[0].id;
  // The full refund falls on page 1; the original payment is on the last page.
  // No page-local projection may make it refundable a second time.
  await fx.pool.query(`INSERT INTO insurance_payments(receipt_number,insurance_company_id,approval_id,invoice_id,patient_id,kind,reversal_of_id,amount_minor,currency,method,payment_date,recorded_by)
    SELECT 'SYN-PAGE-REFUND',insurance_company_id,approval_id,invoice_id,patient_id,'refund',id,amount_minor,currency,'transfer','2026-02-01','synthetic' FROM insurance_payments WHERE id=$1`,[oldest]);
  const filter=`?companyId=${company}`;
  const response=await getReport(filter);
  expect(response?.status).toBe(200);expect(response?.headers.get("cache-control")).toContain("no-store");
  const first=await response!.json();
  const usd={currency:"USD",approvalCount:505,approvedMinor:50500,collectedMinor:20200,refundedMinor:40,netCollectedMinor:20160,remainingMinor:30340};
  const sar={currency:"SAR",approvalCount:2,approvedMinor:1200,collectedMinor:400,refundedMinor:0,netCollectedMinor:400,remainingMinor:800};
  expect(first.totalsByCurrency).toEqual([sar,usd]);
  expect(first.statements[0].byCurrency).toEqual([sar,usd]);
  expect(first.pagination).toEqual({approvals:{offset:0,limit:100,total:507},payments:{offset:0,limit:100,total:508}});
  expect(first.statements[0].approvals.length).toBe(100);expect(first.statements[0].payments.length).toBe(100);
  const approvalIds=new Set<number>(),paymentIds=new Set<number>();
  for(let offset=0;offset<507;offset+=100){
    const r=await getReport(filter+`&approvalOffset=${offset}&paymentOffset=${offset}`);
    expect(r?.status).toBe(200);const page=await r!.json();
    expect(page.totalsByCurrency).toEqual(first.totalsByCurrency);
    expect(page.pagination.approvals.offset).toBe(offset);expect(page.pagination.payments.offset).toBe(offset);
    for(const row of page.statements[0].approvals){expect(approvalIds.has(row.id)).toBe(false);approvalIds.add(row.id);}
    for(const row of page.statements[0].payments){expect(paymentIds.has(row.id)).toBe(false);paymentIds.add(row.id);}
  }
  expect(approvalIds.size).toBe(507);expect(paymentIds.size).toBe(508);
  const independentlyPaged=await (await getReport(filter+"&approvalOffset=500"))!.json();
  expect(independentlyPaged.statements[0].approvals).toHaveLength(7);expect(independentlyPaged.statements[0].payments).toEqual(first.statements[0].payments);
  const last=await (await getReport(filter+"&currency=USD&paymentOffset=500","owner"))!.json();
  expect(last.statements[0].payments.some((p:{id:number})=>p.id===oldest)).toBe(true);
  expect(last.statements[0].payments.some((p:{kind:string})=>p.kind==="refund")).toBe(false);
  expect(last.actionAccess.refundPaymentIds).not.toContain(oldest);
  expect(last.actionAccess.refundPaymentIds.length).toBeGreaterThan(0);
  expect(last.totalsByCurrency).toEqual([usd]);
  const all=await (await getReport())!.json();
  for(const addition of [sar,usd]){
    const before=baseline.totalsByCurrency.find((t:{currency:string})=>t.currency===addition.currency);
    const after=all.totalsByCurrency.find((t:{currency:string})=>t.currency===addition.currency);
    for(const key of ["approvalCount","approvedMinor","collectedMinor","refundedMinor","netCollectedMinor","remainingMinor"] as const)expect(after[key]-(before?.[key]??0)).toBe(addition[key]);
  }
  for(const query of ["?approvalOffset=-1","?paymentOffset=1.5","?approvalOffset=0&approvalOffset=1","?companyId=-1","?currency=XXX"]){
    const refused=await getReport(query);expect(refused?.status).toBe(400);expect(refused?.headers.get("cache-control")).toContain("no-store");
  }
});
