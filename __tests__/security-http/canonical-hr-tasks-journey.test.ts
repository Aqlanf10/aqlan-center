/**
 * M2 slices 99 & 100 — HR & Tasks canonical HTTP security journey on the built application,
 * owned PostgreSQL database and server. Synthetic data only; zero DDL on requests.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";
import { httpTestCredential } from "./_credentials";

const ACCOUNTS = {
  validCorrector:{username:"canon-hrt100-correct",role:"assistant",display:"تصحيح دون دليل",grants:{"hr.attendance.record":true,"hr.attendance.correct":true}},
  recordOnly:{username:"canon-hrt100-record",role:"reception",display:"حضور مستقل",grants:{"hr.attendance.record":true}},
  owner: {
    username: "canon-hrt100-owner",
    role: "admin",
    display: "المالك التجريبي",
  },
  hrManagerNoPay: {
    username: "canon-hrt100-mgr",
    role: "admin",
    display: "مدير الموارد بدون رواتب",
    grants: {
      "hr.directory.view": true,
      "hr.staff.manage": true,
      "hr.reports.view": true,
      "hr.schedules.manage": true,
      "tasks.use": true,
    },
  },
  payrollOfficer: {
    username: "canon-hrt100-pay",
    role: "accountant",
    display: "مسؤول الرواتب",
    grants: {
      "hr.directory.view": true,
      "hr.staff.manage": true,
      "hr.payroll.manage": true,
      "hr.reports.view": true,
    },
  },
  directoryOnly: {
    username: "canon-hrt100-directory",
    role: "admin",
    display: "دليل الطاقم فقط",
    grants: { "hr.directory.view": true },
  },
  payrollOnly: {
    username: "canon-hrt100-payonly",
    role: "accountant",
    display: "المسير فقط",
    grants: { "hr.directory.view": true, "hr.payroll.manage": true },
  },
  doctorSelf: {
    username: "canon-hrt100-doc",
    role: "doctor",
    doctor: true,
    patientScope: "own",
    display: "طبيب المهام والإجازات",
    grants: {
      "tasks.use": true,
      "hr.leaves.request": true,
    },
  },
} as const;

type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 152,
    accounts: ACCOUNTS,
    ownerKey: "owner",
    async seed(db) {
      await db.query(
        `INSERT INTO hr_leave_types(code, name_ar, is_paid, default_days_per_year, allow_negative, requires_attachment)
         VALUES('annual', 'إجازة سنوية', TRUE, 21, FALSE, FALSE)
         ON CONFLICT (code) DO NOTHING`,
      );
    },
  });
}, 300_000);

afterAll(async () => {
  await journey?.close();
}, 60_000);

it("HTTP: /api/hr/staff and /api/hr/reports enforce rule 6615124926 (salary & payroll omitted without hr.payroll.manage) with zero DDL", async () => {
  const pay = await journey.login("payrollOfficer");
  const mgr = await journey.login("hrManagerNoPay");

  // payrollOfficer creates salaried staff
  const createdRes = await journey.api("/api/hr/staff", pay.cookie, {
    method: "POST",
    body: JSON.stringify({
      fullName: "موظف تجريبي براتب",
      jobTitle: "فني",
      department: "assistants",
      hireDate: "2026-01-01",
      workStatus: "active",
      contractKind: "salary",
      salaryAmountMinor: 165_000,
      salaryCurrency: "YER",
      salaryPeriod: "monthly",
      salaryEffectiveOn: "2026-01-01",
    }),
  });
  expect(createdRes.status).toBe(201);
  expect(createdRes.headers.get("cache-control") ?? "").toMatch(/no-store/);
  const staff = (await createdRes.json()) as { id: number };

  // hrManagerNoPay reads /api/hr/staff and /api/hr/staff/[id]: zero trace of 165000!
  const mgrListRes = await journey.api("/api/hr/staff", mgr.cookie);
  expect(mgrListRes.status).toBe(200);
  expect(await mgrListRes.text()).not.toContain("165000");

  const mgrDetailRes = await journey.api(`/api/hr/staff/${staff.id}`, mgr.cookie);
  expect(mgrDetailRes.status).toBe(200);
  expect(await mgrDetailRes.text()).not.toContain("165000");

  // hrManagerNoPay reads /api/hr/reports: omits payrollSummaryByCurrency
  const mgrRep = await (await journey.api("/api/hr/reports", mgr.cookie)).json();
  expect(mgrRep).toHaveProperty("staffSummary");
  expect(mgrRep).not.toHaveProperty("payrollSummaryByCurrency");

  // hrManagerNoPay denied /api/hr/payroll/periods -> 403
  expect((await journey.api("/api/hr/payroll/periods", mgr.cookie)).status).toBe(403);
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: /api/tasks isolates private tasks even from owner and enforces atomic checklist/comment writes with zero DDL", async () => {
  const doc = await journey.login("doctorSelf");
  const owner = await journey.login("owner");

  const createPriv = await journey.api("/api/tasks", doc.cookie, {
    method: "POST",
    body: JSON.stringify({
      title: "مهمة خاصة تجريبية للطبيب",
      description: "خاصة",
      isPrivate: true,
      priority: "normal",
      clientRequestId: "canon-hrt-priv-task-01",
    }),
  });
  expect(createPriv.status).toBe(201);
  const privTask = (await createPriv.json()) as { id: number };

  // Owner gets 404 on doctor's private task
  expect((await journey.api(`/api/tasks/${privTask.id}`, owner.cookie)).status).toBe(404);

  // Doctor adds checklist item & comment on own private task
  expect(
    (
      await journey.api(`/api/tasks/${privTask.id}/checklist`, doc.cookie, {
        method: "POST",
        body: JSON.stringify({ op: "add", label: "مراجعة الملاحظات", clientRequestId: "canon-hrt-chk-01" }),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await journey.api(`/api/tasks/${privTask.id}/comments`, doc.cookie, {
        method: "POST",
        body: JSON.stringify({ body: "تمت المراجعة", clientRequestId: "canon-hrt-cmt-01" }),
      })
    ).status,
  ).toBe(201);

  // Regenerate inventory / check zero DDL on all runtime requests
  expect(await journey.ddlLog()).toEqual([]);
});

it("governed HR: directory access and the admin label grant neither personnel records nor tasks", async () => {
  const { cookie } = await journey.login("directoryOnly");
  expect((await journey.api("/api/hr/directory", cookie)).status).toBe(200);
  for (const path of ["/api/hr/staff", "/api/hr/payroll/periods", "/api/tasks", "/api/hr/reports"]) {
    expect((await journey.api(path, cookie)).status, path).toBe(403);
  }
  const page = await journey.browser.newPage();
  try {
    await journey.browserLogin(page, "directoryOnly");
    expect(await page.locator('a[href="/hr"]').count()).toBeGreaterThan(0);
    await page.goto(journey.baseUrl + "/hr?tab=staff");
    await page.getByTestId("canonical-shell").waitFor();
    await page.getByRole("tab", {name:"الدوام والحضور"}).waitFor();
    expect(await page.getByRole("tab", {name:"الطاقم",exact:true}).count()).toBe(0);
    expect(await page.getByRole("button",{name:"جداول الدوام والورديات"}).count()).toBe(1);
    expect(await page.getByRole("button",{name:"إنشاء جدول وردية"}).count()).toBe(0);
  } finally { await page.close(); }
}, 60_000);

it("governed HR: the existing nine Classic tabs load their authorized endpoints for the owner", async () => {
  const page = await journey.browser.newPage({ viewport: { width: 1440, height: 920 } });
  try {
    await journey.browserLogin(page, "owner");
    await page.locator('aside a[href="/hr"]').first().click();
    const tabs = page.getByRole("tablist", { name: "أقسام الموارد البشرية" });
    await tabs.locator('a[role="tab"]').first().waitFor();
    expect(await tabs.getByRole("tab").count()).toBe(9);
    for (const [name, path] of [
      ["الطاقم", "/api/hr/staff"], ["معاينة الهوية", "/api/hr/identity-preview"],
      ["العقود", "/api/hr/contracts"], ["الدوام والحضور", "/api/hr/attendance"],
      ["الإجازات", "/api/hr/leaves"], ["المسير والصرف", "/api/hr/payroll/periods"],
      ["التقارير", "/api/hr/reports"], ["الإعدادات", "/api/hr/settings"], ["المهام", "/api/tasks"],
    ]) {
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "GET"),
        tabs.getByRole("tab", { name }).click(),
      ]);
      expect(response.status(), path).toBe(200);
    }
  } finally { await page.close(); }
}, 90_000);

it("governed HR: Classic personnel, payroll and private task forms honor independent grants and bookmarks", async () => {
  for (const account of ["hrManagerNoPay", "payrollOnly", "doctorSelf"] as const) {
    const page = await journey.browser.newPage();
    try {
      await journey.browserLogin(page, account);
      await page.goto(journey.baseUrl + "/hr?tab=" + (account === "hrManagerNoPay" ? "staff&onboarding=1" : account === "payrollOnly" ? "tasks" : "payroll"));
      const tabs = page.getByRole("tablist", { name: "أقسام الموارد البشرية" });
      await tabs.locator('a[role="tab"]').first().waitFor();
      expect(await page.getByTestId("owner-hr-trash-button").count()).toBe(0);
      let path: string, submit: string;
      if (account === "hrManagerNoPay") {
        expect(await page.getByTestId("unified-onboarding-modal").count()).toBe(0);
        expect(await tabs.getByRole("tab", { name: "المسير والصرف" }).count()).toBe(0);
        await page.getByRole("button", { name: "ملف موظف جديد" }).click();
        await page.getByLabel("الاسم الكامل").fill("موظف تجريبي دون راتب");
        await page.getByPlaceholder(/مثل: حارس/).fill("منسق");
        expect(await page.getByText("نوع التعاقد وشروط الأجر").count()).toBe(0);
        path = "/api/hr/staff";
        submit = "حفظ";
      } else if (account === "payrollOnly") {
        expect(await tabs.getByRole("tab").count()).toBe(2);
        await tabs.getByRole("tab",{name:"المسير والصرف"}).click();
        await page.getByRole("button", { name: /شهر جديد/ }).click();
        await page.locator('input[type="month"]').fill("2026-06");
        path = "/api/hr/payroll/periods";
        submit = "فتح الفترة";
      } else {
        expect(await tabs.getByRole("tab").count()).toBe(2);
        await page.getByRole("button", { name: "مهمة جديدة" }).click();
        await page.getByLabel("العنوان", { exact: true }).fill("مهمة من شاشة الطاقم");
        await page.getByLabel(/مهمة خاصة/).check();
        path = "/api/tasks";
        submit = "إنشاء";
      }
      const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "POST"),
        page.getByRole("button", { name: submit, exact: true }).click(),
      ]);
      expect(response.status(), path).toBe(201);
    } finally { await page.close(); }
  }
  expect(await journey.ddlLog()).toEqual([]);
}, 120_000);

it("governed HR: owner uses the Classic trash dialog and restores the same visit after refresh", async () => {
  const manager = await journey.login("hrManagerNoPay");
  expect((await journey.api("/api/owner/trash", manager.cookie)).status).toBe(403);
  const { cookie } = await journey.login("owner");
  const created = await journey.api("/api/visits", cookie, {
    method: "POST", body: JSON.stringify({ patientName: "مراجع سلة اصطناعي" }),
  });
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const context = await journey.browser.newContext({ viewport: { width: 1440, height: 920 } });
  const page = await context.newPage();
  try {
    await journey.browserLogin(page, "owner");
    const today = await context.newPage();
    const inQueue = async () => {
      const [response] = await Promise.all([
        today.waitForResponse(r => r.url() === journey.baseUrl + "/api/visits" && r.request().method() === "GET"),
        today.goto(journey.baseUrl + "/visits"),
      ]);
      expect(response.status()).toBe(200);
      await today.locator('[data-testid="canonical-today-queue"][aria-busy="false"]').waitFor();
      const present = (await response.json()).visits.some((visit: { id: number }) => visit.id === id);
      const patient = today.getByTestId("waiting-list").getByText("مراجع سلة اصطناعي");
      await patient.waitFor({ state: present ? "visible" : "hidden" });
      return present;
    };
    expect(await inQueue()).toBe(true);
    await page.getByRole("navigation", { name: "شاشات الهوية الموحّدة" }).locator('a[href="/hr"]').click();
    await page.getByTestId("owner-hr-trash-button").click();
    const modal = page.getByTestId("owner-hr-trash-modal");
    await modal.locator("select").nth(0).selectOption("appointments_visits");
    await modal.locator("select").nth(1).selectOption("visit");
    await modal.locator("#owner-trash-entity-select").selectOption(String(id));
    await modal.getByTestId("owner-trash-preview-button").click();
    await modal.getByLabel(/سبب النقل إلى سلة المحذوفات/).fill("تصحيح إدخال تجريبي مكرر");
    await modal.getByTestId("owner-trash-confirm-move").click();
    const row = modal.getByTestId("owner-trash-item-visit-" + id);
    await row.waitFor();
    expect(await inQueue()).toBe(false);
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("owner-hr-trash-button").click();
    await row.waitFor();
    expect(await inQueue()).toBe(false);
    await row.getByRole("button", { name: /استعادة بنفس/ }).click();
    await row.getByLabel("سبب الاستعادة من السلة").fill("استعادة الإدخال التجريبي بعد المراجعة");
    await row.getByRole("button", { name: "تنفيذ الاستعادة النهائية" }).click();
    await row.waitFor({ state: "detached" });
    expect(await inQueue()).toBe(true);
    const { rows } = await journey.db.query(
      "SELECT action FROM audit_log WHERE actor=$1 AND entity='visit' AND entity_id=$2 AND action IN ('owner.trash.move','owner.trash.restore') ORDER BY id",
      [ACCOUNTS.owner.username, String(id)],
    );
    expect(rows).toEqual([{ action: "owner.trash.move" }, { action: "owner.trash.restore" }]);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await context.close(); }
}, 90_000);

it("governed HR: owner onboards a linked doctor, views their profile and manages service without granting permissions", async () => {
  const page = await journey.browser.newPage({ viewport: { width: 1440, height: 920 } });
  try {
    await journey.browserLogin(page, "owner");
    await page.goto(journey.baseUrl + "/hr?tab=staff");
    await page.getByTestId("open-unified-onboarding").click();
    const dialog = page.getByTestId("unified-onboarding-modal");
    const name = "طبيب ربط تجريبي";
    await dialog.getByLabel("الاسم الكامل للموظف أو الطبيب").fill(name);
    await dialog.getByLabel("اسم الدخول").fill("doctor.hr100");
    await dialog.getByLabel("كلمة المرور الأولية").fill(httpTestCredential("hr100-doctor"));
    await dialog.getByText(/أؤكد أن هذه جهة طبيب جديدة مستقلة/).click();
    await dialog.getByLabel("سبب التسجيل أو الربط").fill("ربط طبيب اصطناعي بحسابه وجهته");
    const commission = dialog.getByLabel(/نسبة العمولة العامة الأولية/);
    expect(await commission.inputValue()).toBe("");
    await dialog.getByTestId("onboarding-preview-btn").click();
    await dialog.getByText(/أدخل نسبة العمولة صراحةً/).waitFor();
    await commission.fill("40");
    await dialog.getByTestId("onboarding-preview-btn").click();
    await dialog.getByTestId("unified-onboarding-preview").waitFor();
    await dialog.getByText(/أؤكد مراجعة خطة الإنشاء والربط/).click();
    const [receipt] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === "/api/hr/onboarding" && r.request().method() === "POST"),
      dialog.getByTestId("onboarding-commit-btn").click(),
    ]);
    expect(receipt.status()).toBe(201);
    const { staffId, userId, partyId } = await receipt.json();
    for (const id of [staffId, userId, partyId]) expect(id).toBeGreaterThan(0);
    const binding = async () => (await journey.db.query(
      "SELECT h.user_id, u.party_id, u.authorization_mode, u.permissions::jsonb AS permissions, h.work_status FROM hr_staff h JOIN users u ON u.id=h.user_id WHERE h.id=$1",
      [staffId],
    )).rows[0];
    const expected = {
      user_id: userId, party_id: partyId, authorization_mode: "canonical",
      permissions: { confirmation: "pending", patientScope: "none", appointmentScope: "none", grants: {} },
      work_status: "active",
    };
    expect(await binding()).toMatchObject(expected);
    await page.reload();
    await page.getByRole("link", { name, exact: true }).click();
    const profile = page.getByRole("navigation", { name: "تبويبات ملف الموظف" });
    await profile.waitFor();
    expect(await profile.getByRole("link").count()).toBe(4);
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await page.getByRole("button", { name: "إغلاق الملف" }).click();
    for (const action of ["terminate", "reactivate"]) {
      await page.getByTestId("staff-lifecycle-btn-" + staffId).click();
      const lifecycle = page.getByTestId("staff-service-lifecycle-modal");
      if (action === "terminate") await lifecycle.getByLabel(/إنهاء خدمة فوري الآن/).check();
      await lifecycle.getByLabel("سبب قرار الخدمة").fill("قرار تجريبي لدورة خدمة الطبيب");
      const [result] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === "/api/hr/staff/" + staffId + "/lifecycle" && r.request().method() === "POST"),
        lifecycle.getByTestId("confirm-staff-" + action).click(),
      ]);
      expect(result.status(), action).toBe(200);
      await page.reload();
    }
    expect(await binding()).toMatchObject(expected);
    expect(await journey.ddlLog()).toEqual([]);
  } finally { await page.close(); }
}, 90_000);

it("governed HR: identity reconcile is explicit, owner-protected and rotates the linked account's session", async () => {
 const owner=await journey.browser.newPage({viewport:{width:1280,height:900}});
 try {
  const prior = await journey.login("directoryOnly");
  await journey.browserLogin(owner,"owner");
  await owner.goto(journey.baseUrl+"/hr?tab=identity");
  const panel=owner.getByTestId("identity-reconcile-section");
  await panel.locator("summary").click();
  await panel.getByLabel(/الاسم الكامل لملف HR الجديد/).fill("ملف هوية من حساب دليل اصطناعي");
  await panel.getByRole("checkbox",{name:new RegExp("حساب #"+journey.ids.directoryOnly+" —")}).check();
  await panel.getByLabel(/سبب التسوية الإلزامي/).fill("شاهد ربط صريح من واجهة الهوية");
  await panel.getByLabel(/أؤكد أن المعرفات المختارة/).check();
  const [planned]=await Promise.all([
    owner.waitForResponse(response=>new URL(response.url()).pathname==="/api/hr/identity-reconcile"&&response.request().method()==="POST"&&response.request().postDataJSON().mode==="plan"),
    panel.getByTestId("reconcile-build-plan-btn").click(),
  ]);
  expect(planned.status()).toBe(200);
  const plannedBody=await planned.json();
  expect(plannedBody.plan.steps[0]).toMatchObject({action:"create",userIds:[journey.ids.directoryOnly],partyId:null,conflicts:[]});
  const plan=panel.getByTestId("reconcile-plan-box");
  await plan.waitFor();
  await plan.getByLabel(/أوافق صراحةً على تطبيق خطة التسوية/).check();
  const [applied]=await Promise.all([
    owner.waitForResponse(response=>new URL(response.url()).pathname==="/api/hr/identity-reconcile"&&response.request().method()==="POST"&&response.request().postDataJSON().mode==="apply"),
    panel.getByTestId("reconcile-apply-btn").click(),
  ]);
  expect(applied.status()).toBe(200);
  const receipt=(await applied.json()).receipt;
  expect(receipt.people[0].staffId).toBeGreaterThan(0);
  expect((await journey.db.query("SELECT id FROM hr_staff_account_links WHERE staff_id=$1 AND user_id=$2 AND closed_at IS NULL",[receipt.people[0].staffId,journey.ids.directoryOnly])).rows).toHaveLength(1);
  expect((await journey.api("/api/auth/me",prior.cookie)).status).toBe(401);
  const fresh=await journey.login("directoryOnly");
  expect(fresh.status).toBe(200);
  expect((await journey.api("/api/hr/staff",fresh.cookie)).status).toBe(403);
  const limited=await journey.browser.newPage();
  try{
   await journey.browserLogin(limited,"hrManagerNoPay");
   await limited.goto(journey.baseUrl+"/hr?tab=identity");
   await limited.getByTestId("identity-gap-summary").waitFor();
   expect(await limited.getByTestId("identity-reconcile-section").count()).toBe(0);
   await limited.goto(journey.baseUrl+"/hr?tab=staff");
   await limited.getByRole("link", { name:"ملف هوية من حساب دليل اصطناعي", exact:true }).click();
   await limited.getByRole("button", { name:"تعديل بيانات الموظف", exact:true }).click();
   const editor = limited.getByRole("dialog");
   await editor.getByLabel("الاسم الكامل", {exact:true}).fill("ملف هوية اصطناعي مصحح");
   const before = (await journey.db.query("SELECT work_status,hire_date,end_date FROM hr_staff WHERE id=$1",[receipt.people[0].staffId])).rows[0];
   const [patched] = await Promise.all([
     limited.waitForResponse(r=>new URL(r.url()).pathname==="/api/hr/staff/"+receipt.people[0].staffId && r.request().method()==="PATCH"),
     editor.getByRole("button",{name:"حفظ",exact:true}).click(),
   ]);
   expect(patched.status()).toBe(200);
   const submitted=patched.request().postDataJSON();
   for (const key of ["workStatus","hireDate","endDate","contractKind"]) expect(submitted).not.toHaveProperty(key);
   expect((await journey.db.query("SELECT full_name,work_status,hire_date,end_date FROM hr_staff WHERE id=$1",[receipt.people[0].staffId])).rows[0]).toMatchObject({...before,full_name:"ملف هوية اصطناعي مصحح"});
   expect((await journey.api("/api/auth/me",fresh.cookie)).status).toBe(200);
  }finally{await limited.close();}
  expect(await journey.ddlLog()).toEqual([]);
 }finally{await owner.close();}
}, 90_000);

it("governed attendance sub-tabs use independent grants and never fetch forbidden reads", async()=>{
 for(const [key,visible,hidden] of [
  ["validCorrector","طلبات التصحيح",""],
  ["recordOnly","سجل الحضور اليومي","طلبات التصحيح"],
 ] as const) {
  const page=await journey.browser.newPage({viewport:{width:390,height:844}});
  try{
   await journey.browserLogin(page,key);
   const requested:string[]=[];page.on("request",r=>{if(r.method()==="GET")requested.push(new URL(r.url()).pathname)});
   const awaited=key==="recordOnly"?"/api/hr/attendance":"/api/hr/attendance/corrections";
   const [read]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===awaited && r.request().method()==="GET"),page.goto(journey.baseUrl+"/hr?tab=attendance")]);
   expect(read.status()).toBe(200);
   await page.getByRole("button",{name:visible}).waitFor();
   if(hidden) expect(await page.getByRole("button",{name:hidden}).count()).toBe(0);
   else expect(await page.getByRole("button",{name:"سجل الحضور اليومي"}).count()).toBe(1);
   expect(await page.getByRole("button",{name:"جداول الدوام والورديات"}).count()).toBe(0);
   if(key==="recordOnly") expect(requested).not.toContain("/api/hr/attendance/corrections");
   expect(requested).not.toContain("/api/hr/schedules");
  }finally{await page.close()}
 }
},60000);
