/**
 * M2 slices 101–105 — Final 50 routes canonical HTTP security journey on the built application,
 * owned PostgreSQL database and server. Synthetic data only; zero DDL on requests.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { httpTestCredential } from "./_credentials";
import { SYNTHETIC_PLAN_TEMPLATES } from "../fixtures/canonical-plan-template-catalog";
import { openCanonicalJourney, journeyPassword, type CanonicalJourney } from "./_canonical-journey-harness";

const ACCOUNTS = {
  owner: {
    username: "canon-f50-owner",
    role: "admin",
    display: "المالك التجريبي",
  },
  adminZero: { username: "canon-f50-admin-zero", role: "admin", display: "مدير دون منح", grants: {} },
  // Independent login: adminZero deliberately rotates its password in the owner-setup witness.
  backupAdminZero: { username: "canon-f50-backup-admin-zero", role: "admin", display: "مدير احتياطي دون منح", grants: {} },
  templateReader: { username:"canon-f50-template-reader",role:"doctor",display:"قارئ قوالب",grants:{"clinical.plans.view":true} },
  templateEditor: { username:"canon-f50-template-editor",role:"reception",display:"محرر القوالب",grants:{"clinical.plans.view":true,"settings.view":true,"settings.operational.edit":true} },
  costOnly: { username:"canon-f50-cost-only",role:"accountant",display:"قارئ ربط المواد",grants:{"finance.cost-prices.view":true} },
  costReader: { username:"canon-f50-cost-reader",role:"accountant",display:"قارئ التكلفة",grants:{"settings.view":true,"finance.cost-prices.view":true} },
  policyEditor: { username:"canon-f50-policy-editor",role:"accountant",display:"محرر سياسة الخصم",grants:{"settings.view":true,"finance.cost-prices.view":true,"settings.finance.edit":true} },
  opsCoord: {
    username: "canon-f50-ops",
    role: "reception",
    patientScope: "all",
    display: "منسق التشغيل",
    grants: {
      "settings.view": true,
      "settings.operational.edit": true,
      "reports.operational.view": true,
      "messages.use": true,
      "staff.view": true,
      "audit.view": true,
      "inventory.references.view": true,
    },
  },
  ownDoc: {
    username: "canon-f50-doc",
    role: "doctor",
    doctor: true,
    patientScope: "own",
    display: "طبيب بعمولته الخاصة",
    grants: {
      "finance.commissions.view-own": true,
      "messages.use": true,
      "reports.operational.view": true,
    },
  },
} as const;

type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 154,
    accounts: ACCOUNTS,
    ownerKey: "owner",
    async seed(db) {
      await db.query(
        `UPDATE users SET commission_config = '{"defaultPercent":40}' WHERE username = 'canon-f50-doc'`,
      );
    },
  });
}, 300_000);

afterAll(async () => {
  await journey?.close();
}, 60_000);

it("HTTP: enforces money visibility (rule 6615124926) and capability gates across final M2 routes with zero DDL", async () => {
  const owner = await journey.login("owner");
  const ops = await journey.login("opsCoord");
  const doc = await journey.login("ownDoc");

  // 1) /api/users: opsCoord (staff.view without commission grants) sees accounts without commissionConfig; owner sees commissionConfig
  const opsUsersRes = await journey.api("/api/users", ops.cookie);
  expect(opsUsersRes.status).toBe(200);
  expect(opsUsersRes.headers.get("cache-control")).toContain("no-store");
  const opsUsers = await opsUsersRes.json();
  const docInOps = opsUsers.find((u: { username: string }) => u.username === "canon-f50-doc");
  expect(docInOps).toBeTruthy();
  expect(docInOps).not.toHaveProperty("commissionConfig");

  const ownerUsers = await (await journey.api("/api/users", owner.cookie)).json();
  const docInOwner = ownerUsers.find((u: { username: string }) => u.username === "canon-f50-doc");
  expect(docInOwner.commissionConfig).toMatchObject({ defaultPercent: 40 });

  // 2) /api/settings/material-rates: opsCoord refused 403 on GET (missing finance.cost-prices.view), owner 200
  expect((await journey.api("/api/settings/material-rates", ops.cookie)).status).toBe(403);
  expect((await journey.api("/api/settings/material-rates", owner.cookie)).status).toBe(200);

  // 3) /api/executive: ownDoc gets operational + ownCommission only, never clinic-wide billing/expenses
  const execDocRes = await journey.api("/api/executive", doc.cookie);
  expect(execDocRes.status).toBe(200);
  const execDoc = await execDocRes.json();
  expect(execDoc).toHaveProperty("operational");
  expect(execDoc).not.toHaveProperty("billingByCurrency");
  expect(execDoc).not.toHaveProperty("expensesByCurrency");

  // 4) /api/reports/daily-clinic: opsCoord gets operational-only report (no invoices/expenses); ownDoc refused 403
  expect((await journey.api("/api/reports/daily-clinic?date=2026-12-01", doc.cookie)).status).toBe(403);
  const dailyOps = await (
    await journey.api("/api/reports/daily-clinic?date=2026-12-01", ops.cookie)
  ).json();
  expect(dailyOps).toHaveProperty("attendees");
  expect(dailyOps).not.toHaveProperty("invoices");
  expect(dailyOps).not.toHaveProperty("expenses");

  // 5) /api/settings/display/announcements + /api/messages + /api/settings/readiness
  const annCreate = await journey.api("/api/settings/display/announcements", ops.cookie, {
    method: "POST",
    body: JSON.stringify({ title: "SYN إعلان صالة", body: "يرجى الانتظار في الاستراحة" }),
  });
  expect(annCreate.status).toBe(201);

  const msgCreate = await journey.api("/api/messages", ops.cookie, {
    method: "POST",
    body: JSON.stringify({ to: { type: "user", id: docInOps.id }, body: "SYN تحية للطبيب" }),
  });
  expect(msgCreate.status).toBe(201);

  const readinessRes = await journey.api("/api/settings/readiness", ops.cookie);
  expect(readinessRes.status).toBe(200);
  expect(readinessRes.headers.get("cache-control")).toContain("no-store");
  const readiness = await readinessRes.json();
  expect(readiness.checks.find((check: {id: string}) => check.id === "backup_system")).toMatchObject({status: "warn"});
  expect((await journey.api("/api/settings/readiness", doc.cookie)).status).toBe(403);
  // The original readiness screen is safe for audit.view, not an admission to
  // held backup/restore/export. Both owner and delegated operator see honest status.
  for (const [key, viewport] of [["owner", {width: 1280, height: 820}], ["opsCoord", {width: 390, height: 844}]] as const) {
    const page = await journey.browser.newPage({viewport});
    try {
      await journey.browserLogin(page, key);
      await page.goto(journey.baseUrl + "/settings/readiness");
      await page.getByRole("heading", {name: "جاهزية الإطلاق والتشغيل"}).waitFor();
      await page.getByText("لم تُعتمد مسارات إنشاء أو تنزيل النسخ", {exact: false}).waitFor();
      expect(await page.locator("a[href='/settings/export'],a[href='/display'],a[href='/settings/ai']").count()).toBe(0);
      if(key!=="owner") expect(await page.locator("a[href='/settings/backup']").count()).toBe(0);
    } finally {
      await page.close();
    }
  }
  for (const path of ["/api/backup", "/api/backup/full", "/api/backup/documents", "/api/export?kind=patients"]) {
    expect((await journey.api(path, owner.cookie)).ok).toBe(false);
  }

  expect(await journey.ddlLog()).toEqual([]);
});

it("restores the classic daily report link and full view only for the canonical owner", async () => {
  for (const who of ["owner", "opsCoord"] as const) {
    const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      const page = await context.newPage();
      await journey.browserLogin(page, who);
      const nav = page.getByRole("navigation", { name: "شاشات الهوية الموحّدة" });
      const reportLink = nav.getByRole("link", { name: "كشف إقفال اليوم", exact: true });
      if (who === "owner") {
        await reportLink.waitFor();
        await reportLink.click();
        await page.getByTestId("daily-clinic-result").waitFor();
        await page.getByTestId("daily-clinic-print").waitFor();
      } else {
        expect(await reportLink.count()).toBe(0);
        await page.goto(`${journey.baseUrl}/reports/daily-clinic?date=2026-12-01`);
        expect(await page.getByTestId("daily-clinic-result").count()).toBe(0);
        expect(await page.getByTestId("daily-clinic-print").count()).toBe(0);
      }
    } finally {
      await context.close();
    }
  }
  expect(await journey.ddlLog()).toEqual([]);
});

it("owner setup status is restricted to the protected canonical owner, not administrator label", async () => {
  const owner = await journey.login("owner");
  const admin = await journey.login("adminZero");
  const doctor = await journey.login("ownDoc");
  const path = "/api/settings/owner-setup";
  const result = await journey.api(path, owner.cookie);
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toContain("no-store");
  const payload = await result.json();
  expect(payload).toMatchObject({ entryMode: "canonical", currentUserIsOwner: true, currentUserEligible: false, pendingChallengeExpiresAt: null });
  expect(payload.environmentLabel).not.toMatch(/db=|proj=|renv=/);
  for (const login of [admin, doctor]) {
    expect(login.status).toBe(200);
    const refusal = await journey.api(path, login.cookie);
    expect(refusal.status).toBe(403);
    expect(refusal.headers.get("cache-control")).toContain("no-store");
    expect(await refusal.json()).not.toHaveProperty("ownerSummary");
  }
  const changed = await journey.api("/api/auth/password", admin.cookie, { method:"POST", body: JSON.stringify({currentPassword:journeyPassword(ACCOUNTS.adminZero.username),newPassword:httpTestCredential("canon-f50-new-admin-password")})});
  expect(changed.status).toBe(200);
  const stale = await journey.api(path, admin.cookie);
  expect(stale.status).toBe(401);
  expect(stale.headers.get("cache-control")).toContain("no-store");
  expect(await journey.ddlLog()).toEqual([]);
});

it("native specialized settings keep operational and finance controls independent in actual RTL browser", async()=>{
  const cases=[["owner",true,true,true,true],["opsCoord",true,false,false,false],["costReader",false,true,false,false],["policyEditor",false,true,false,true]] as const;
  for(const [key,canAppointmentEdit,canReadRates,canWriteRates,canToggle] of cases){
    const page=await journey.browser.newPage({viewport:key==="owner"?{width:1280,height:820}:{width:390,height:844}});
    const pricedCalls:string[]=[];
    page.on("request",r=>{if(new URL(r.url()).pathname==="/api/services")pricedCalls.push(r.url());});
    try{
      await journey.browserLogin(page,key);
      await page.goto(journey.baseUrl+"/settings");
      await page.getByRole("heading",{name:/إعدادات/}).first().waitFor();
      await page.locator("main a[href='/settings/appointment-services']").first().waitFor();
      expect(await page.locator("main a[href='/settings/material-rates']").count()>0).toBe(canReadRates);
      await page.goto(journey.baseUrl+"/settings/appointment-services");
      await page.getByRole("heading",{name:"خدمات المواعيد"}).waitFor();
      await page.getByTestId("no-delete-note").waitFor();
      await expect.poll(()=>page.getByTestId("add-service").count()).toBe(canAppointmentEdit?1:0);
      if(!canAppointmentEdit)expect(await page.getByTestId("service-edit").count()+await page.getByTestId("service-toggle").count()).toBe(0);
      await page.goto(journey.baseUrl+"/settings/material-rates");
      if(!canReadRates){
        await page.getByTestId("canonical-workspace").waitFor();
        expect(await page.getByRole("heading",{name:"نسب إهلاك المواد"}).count()).toBe(0);
      }else{
        await page.getByRole("heading",{name:"نسب إهلاك المواد"}).waitFor();
        // Wait for the fully resolved cost snapshot rather than a loading shell.
        await page.locator('[data-testid="material-rates-list"][data-loaded="1"]').waitFor();
        await expect.poll(()=>page.getByTestId("material-rate-editor").count()).toBe(canWriteRates?1:0);
        await expect.poll(()=>page.getByTestId("material-policy-toggle").count()).toBe(canToggle?1:0);
        if(key==="owner"){
          await page.getByLabel("التخصص",{exact:true}).selectOption("__custom");
          await page.getByLabel("اسم الفئة (لاتيني)").fill("syn-browser");
          await page.getByLabel("النسبة %").fill("7.5");
          const [saved]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==="/api/settings/material-rates"&&r.request().method()==="POST"), page.getByRole("button",{name:"حفظ النسبة"}).click()]);
          expect(saved.status()).toBe(200);
          await page.getByTestId("material-rates-list").getByText("syn-browser",{exact:true}).waitFor();
        }
      }
      expect(pricedCalls).toEqual([]);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    }finally{await page.close();}
  }
  expect(await journey.ddlLog()).toEqual([]);
},120_000);

it("native template settings protect clinical-only reads, and material mapping is read-only without priced selectors",async()=>{
 const planKey="plans.specialty_templates";
 await journey.db.query("INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",[planKey,JSON.stringify(SYNTHETIC_PLAN_TEMPLATES)]);
 const {rows:[service]}=await journey.db.query("INSERT INTO services(name,price_minor,is_active,price_configured,category) VALUES('SYN mapping service',998877,TRUE,TRUE,'cleaning') RETURNING id");
 const {rows:[item]}=await journey.db.query("INSERT INTO inventory_items(name,unit,created_by) VALUES('SYN mapping material','box','synthetic') RETURNING id");
 await journey.db.query("INSERT INTO service_materials(service_id,item_id,qty_per_unit,created_by) VALUES($1,$2,$3,'synthetic')",[service.id,item.id,0.25]);
 for(const key of ["templateEditor","templateReader"] as const){
  const page=await journey.browser.newPage({viewport:key==="templateEditor"?{width:1280,height:860}:{width:390,height:844}});
  const settingsRequests:string[]=[];
  page.on("request",r=>{if(new URL(r.url()).pathname==="/api/settings") settingsRequests.push(r.method());});
  try{
   await journey.browserLogin(page,key);
   await page.goto(journey.baseUrl+"/settings/plan-templates");
   await page.locator('[data-testid="plan-templates-summary"][data-loaded="1"]').waitFor();
   const editor=key==="templateEditor";
   expect(await page.getByTestId("template-settings-editor").count()).toBe(editor?1:0);
   if(editor){
    expect(settingsRequests).toContain("GET");
    await page.getByRole("button",{name:/قالب خطة اصطناعي/}).click();
    await page.getByLabel("اسم القالب",{exact:true}).fill("قالب اصطناعي معدل");
    const [saved]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==="/api/settings"&&r.request().method()==="PATCH"),page.getByRole("button",{name:"احفظ القوالب",exact:true}).click()]);
    expect(saved.status()).toBe(200);
    await page.locator('[data-testid="plan-templates-summary"][data-loaded="1"]').waitFor();
    await page.getByRole("button",{name:/قالب اصطناعي معدل/}).waitFor();
    const row=(await journey.db.query("SELECT value FROM settings WHERE key=$1",[planKey])).rows[0];
    expect(JSON.parse(row.value)[0].name).toBe("قالب اصطناعي معدل");
   }else{
    await page.getByRole("button",{name:/قالب اصطناعي معدل/}).waitFor();
    expect(settingsRequests).toEqual([]);
    expect(await page.getByRole("button",{name:"احفظ القوالب",exact:true}).count()).toBe(0);
   }
  }finally{await page.close();}
 }
 for(const key of ["owner","costOnly","opsCoord"] as const){
  const page=await journey.browser.newPage({viewport:{width:390,height:844}});
  const selectorRequests:string[]=[];
  page.on("request",r=>{if(["/api/services","/api/inventory"].includes(new URL(r.url()).pathname))selectorRequests.push(r.url());});
  try{
   await journey.browserLogin(page,key);
   await page.goto(journey.baseUrl+"/settings/service-materials");
   if(key==="opsCoord"){
    await page.getByTestId("canonical-workspace").waitFor();
    expect(await page.getByTestId("service-material-read-only").count()).toBe(0);
   }else{
    await page.getByTestId("service-material-read-only").waitFor();
    await page.getByTestId("service-material-mappings").getByText("SYN mapping service",{exact:false}).waitFor();
    expect(await page.getByTestId("service-material-editor").count()).toBe(0);
    expect(await page.getByRole("button",{name:"احذف الربط"}).count()).toBe(0);
   }
   expect(selectorRequests).toEqual([]);
  }finally{await page.close();}
 }
 expect(await journey.ddlLog()).toEqual([]);
},120_000);

it("native announcement settings display read-only records without edit actions",async()=>{
 for(const key of ["costReader","opsCoord"] as const) {
  const page=await journey.browser.newPage({viewport:{width:390,height:844}});
  try{
   await journey.browserLogin(page,key);
   await page.goto(journey.baseUrl+"/settings");
   const search=page.getByLabel("بحث في الإعدادات");await search.waitFor();
   await page.getByRole("button",{name:/الفئات/}).click();
   await page.locator("#settings-categories").getByRole("button",{name:/الاستقبال/}).click();
   await page.getByText("الإعلانات المتناوبة",{exact:false}).first().waitFor();
   expect(await page.getByRole("button",{name:"إضافة إعلان",exact:true}).count()).toBe(key==="opsCoord"?1:0);
   if(key==="costReader") expect(await page.getByRole("button",{name:"تحريك الإعلان للأعلى"}).count()).toBe(0);
  }finally{await page.close()}
 }
},60000);

it("native backup status is read-only for the protected canonical owner, never admin by role",async()=>{
 const owner=await journey.login("owner"),delegate=await journey.login("opsCoord"),zero=await journey.login("backupAdminZero");
 for(const user of [owner,delegate,zero]) expect(user.status).toBe(200);
 const route="/api/settings/backup";
 const result=await journey.api(route,owner.cookie);
 expect(result.status).toBe(200);
 expect(result.headers.get("cache-control")).toContain("no-store");
 expect(await result.json()).toMatchObject({mode:"canonical-status-only",restoreVerified:false});
 for(const user of [delegate,zero]){
   const deny=await journey.api(route,user.cookie);expect(deny.status).toBe(403);expect(deny.headers.get("cache-control")).toContain("no-store");expect(await deny.json()).not.toHaveProperty("policy");
 }
 for(const held of ["/api/settings/backup/run","/api/settings/backup/config","/api/settings/backup/restore","/api/settings/backup/device-restore","/api/settings/reset"]){
   expect((await journey.api(held,owner.cookie,{method:"POST",body:JSON.stringify({})})).ok,held).toBe(false);
 }
 const page=await journey.browser.newPage({viewport:{width:390,height:844}});
 try{
   await journey.browserLogin(page,"owner");
   await page.goto(journey.baseUrl+"/settings/backup");
   await page.getByTestId("canonical-backup-status").waitFor();
   expect(await page.getByRole("button",{name:/نسخ الآن|حذف النسخة|اختبار الاستعادة/}).count()).toBe(0);
   expect(await page.locator('input[type=file],a[href^="/api/backup"],a[href^="/api/export"]').count()).toBe(0);
 }finally{await page.close();}
 expect(await journey.ddlLog()).toEqual([]);
},60000);
