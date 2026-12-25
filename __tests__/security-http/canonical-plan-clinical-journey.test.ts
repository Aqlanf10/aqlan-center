import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";
import { seedCanonicalClinicalPlan } from "../fixtures/canonical-clinical-plans";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const ACCOUNTS = {
  owner: { username: "canon-pc-owner", role: "admin", display: "مالك تجريبي" },
  own: { username: "canon-pc-own", role: "doctor", doctor: true, display: "طبيب خطط تجريبي", patientScope: "own", grants: { "clinical.plans.view": true } },
  all: { username: "canon-pc-all", role: "reception", display: "قارئ خطط تجريبي", patientScope: "all", grants: { "clinical.plans.view": true } },
  none: { username: "canon-pc-none", role: "doctor", doctor: true, display: "بلا نطاق مرضى", patientScope: "none", grants: { "clinical.plans.view": true } },
  adjacent: { username: "canon-pc-denied", role: "admin", display: "مدير بلا خطط", patientScope: "all", grants: { "clinical.xrays.view": true } },
  editor: { username: "canon-pc-editor", role: "doctor", doctor: true, display: "محرر مسودة", patientScope: "own", grants: { "clinical.plans.view": true, "clinical.plans.edit":true } },
  ledger: { username: "canon-pc-ledger", role: "accountant", display: "حساب فقط", patientScope: "all", grants: { "finance.patient-ledger.view": true } },
  prices: { username: "canon-pc-prices", role: "reception", display: "سعر فقط", patientScope: "all", grants: { "finance.invoices.view": true } },
  money: { username: "canon-pc-money", role: "accountant", display: "مالية فقط", patientScope: "all", grants: { "finance.patient-ledger.view": true, "finance.invoices.view": true } },
  full: { username: "canon-pc-full", role: "doctor", doctor: true, display: "قارئ كامل", patientScope: "own", grants: { "clinical.plans.view": true, "finance.patient-ledger.view": true, "finance.invoices.view": true } },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
const ids = { patient: 0, outside: 0, plan: 0, item: 0, outsidePlan: 0, fullPlan: 0, draftPatient:0,draftPlan:0,draftItem:0 };
beforeAll(async () => {
  journey = await openCanonicalJourney({ portOffset: 50, accounts: ACCOUNTS, ownerKey: "owner", async seed(q, _users, parties) {
    ids.patient = (await q.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-PC','SYN clinical plan patient',$1) RETURNING id", [parties.own])).rows[0].id;
    ids.outside = (await q.query("INSERT INTO patients(patient_number,full_name) VALUES('SYN-PC-OUT','SYN outside plan patient') RETURNING id")).rows[0].id;
    Object.assign(ids, await seedCanonicalClinicalPlan(q, ids.patient, parties.own));
    ids.outsidePlan = (await seedCanonicalClinicalPlan(q, ids.outside)).plan;
    // Full clinical+financial owner-scope witness without changing the existing
    // assigned doctor of the fixture. A second distinct patient belongs to full.
    const fullPatient = (await q.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-PC-FULL','SYN full print patient',$1) RETURNING id", [parties.full])).rows[0].id;
    ids.fullPlan = (await seedCanonicalClinicalPlan(q, fullPatient, parties.full)).plan;
    ids.draftPatient=(await q.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-PC-DRAFT','SYN draft layout patient',$1) RETURNING id",[parties.editor])).rows[0].id;
    ids.draftPlan=(await q.query("INSERT INTO treatment_plans(patient_id,title,total_minor,base_currency,start_date) VALUES($1,'SYN editable draft',40000,'YER','2026-11-01') RETURNING id",[ids.draftPatient])).rows[0].id;
    ids.draftItem=(await q.query("INSERT INTO plan_items(plan_id,service_name,quantity,unit_price_minor,planned_visit_number,session_count) VALUES($1,'SYN layout item',1,40000,1,1) RETURNING id",[ids.draftPlan])).rows[0].id;
  } });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("HTTP: a scoped canonical clinical-plan reader can read the saved plan without a legacy session", async () => {
  const session = await journey.login("own");
  expect(session.status).toBe(200);
  const response = await journey.api(`/api/patients/${ids.patient}/plans`, session.cookie);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ projection: "patient-plan-clinical", clinicTimeZone: "Asia/Aden", patientId: ids.patient, plans: [{ id: ids.plan, title: "SYN clinical treatment plan" }] });
  expect(await journey.ddlLog()).toEqual([]);
});

it("HTTP: independent permission, patient scope, exact projection and no query expansion", async () => {
  const path = `/api/patients/${ids.patient}/plans`;
  expect((await journey.api(path, "")).status).toBe(401);
  for (const key of ["none", "adjacent"] as const) expect((await journey.api(path, (await journey.login(key)).cookie)).status).toBe(403);
  for (const key of ["own", "all", "owner"] as const) {
    const session = await journey.login(key), response = await journey.api(path, session.cookie), body = await response.json();
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toContain("no-store");
    expect(body.clinicTimeZone).toBe("Asia/Aden"); expect(Object.keys(body).sort()).toEqual(["clinicTimeZone", "hasMore", "patientId", "plans", "projection"]);
    expect(Object.keys(body.plans[0].items[0]).sort()).toEqual(["caseSite", "category", "doctorName", "doneAt", "id", "note", "plannedVisitNumber", "quantity", "serviceName", "sessionCount", "sessionsCompleted", "status", "surfaces", "toothCode"]);
    expect(JSON.stringify(body)).not.toMatch(/9900123|Minor|price|currency|billing|installment|invoice|payment|patientName|patientPhone/i);
    for (const query of ["includeMoney=1", "scope=all", `patientId=${ids.outside}`]) expect((await journey.api(`${path}?${query}`, session.cookie)).status).toBe(400);
  }
  const own = await journey.login("own"), outside = await journey.api(`/api/patients/${ids.outside}/plans`, own.cookie), missing = await journey.api("/api/patients/2147483647/plans", own.cookie);
  expect(outside.status).toBe(404); expect(missing.status).toBe(404); expect(await outside.json()).toEqual(await missing.json());
});
it("HTTP: malformed historical references fail without private details or partial plans", async () => {
  const session = await journey.login("owner");
  await journey.db.query("UPDATE plan_items SET status='SYN-invalid' WHERE id=$1", [ids.item]);
  try {
    const response = await journey.api(`/api/patients/${ids.patient}/plans`, session.cookie); expect(response.status).toBe(409);
    const body = await response.json(); expect(body.code).toBe("plan_stored_data_invalid"); expect(JSON.stringify(body)).not.toMatch(/SELECT|SYN-invalid|SYN saved|9900123/);
  } finally { await journey.db.query("UPDATE plan_items SET status='planned' WHERE id=$1", [ids.item]); }
  expect(await journey.ddlLog()).toEqual([]);
});
async function openPlans(page: import("playwright").Page, key: Key = "own", signed = false) {
  if (!signed) await journey.browserLogin(page, key);
  await page.goto(`${journey.baseUrl}/patients/${ids.patient}?tab=treatment&sub=plans`);
  await page.getByRole("button", { name: "عرض الخطط السريرية", exact: true }).click();
  const panel = page.getByTestId("canonical-clinical-plans");
  await panel.getByText("SYN recorded service", { exact: true }).waitFor();
  return panel;
}
it("browser: clinical facts at 390px, actual completed sessions, no financial numbers or writer", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
  try {
    const page = await context.newPage(), calls: string[] = [];
    await journey.browserLogin(page, "own"); page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) calls.push(`${request.method()} ${path}`); });
    const panel = await openPlans(page, "own", true);
    await panel.getByText("الجلسات المنجزة", { exact: true }).locator("..").getByText("1", { exact: true }).waitFor();
    await panel.getByText("الجلسات المطلوبة المسجلة", { exact: true }).locator("..").getByText("3", { exact: true }).waitFor();
    expect(await panel.textContent()).not.toMatch(/9900123|99|SYN outside/);
    expect(await panel.locator("input,textarea,select,canvas,img").count()).toBe(0);
    expect(calls.filter(call => call.endsWith(`/patients/${ids.patient}/plans`))).toEqual([`GET /api/patients/${ids.patient}/plans`]);
    expect(calls.some(call => /^(POST|PUT|PATCH|DELETE) /.test(call))).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (process.env.HR_EVIDENCE_DIR) { mkdirSync(process.env.HR_EVIDENCE_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.HR_EVIDENCE_DIR, "clinical-plans-390.png"), fullPage: true }); }
  } finally { await context.close(); }
});
it("browser: an adjacent imaging grant and admin role do not expose the plan entrance", async () => {
  const context = await journey.browser.newContext();
  try { const page = await context.newPage(); await journey.browserLogin(page, "adjacent"); await page.goto(`${journey.baseUrl}/patients/${ids.patient}?tab=files`); await page.getByRole("button", { name: "عرض دراسات السيفالومتري" }).waitFor(); await page.getByTestId("patient-tab-treatment").click(); expect(await page.getByTestId("patient-subtab-plans").count()).toBe(0); expect(await page.getByRole("button", { name: "عرض الخطط السريرية" }).count()).toBe(0); }
  finally { await context.close(); }
});
it("browser: failed refresh clears old clinical values without claiming an empty patient", async () => {
  const context = await journey.browser.newContext();
  try {
    const page = await context.newPage(), panel = await openPlans(page);
    await page.route(`**/api/patients/${ids.patient}/plans`, route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "SYN temporarily unavailable" }) }));
    await panel.getByRole("button", { name: "تحديث الخطط السريرية" }).click(); await panel.getByRole("alert").waitFor();
    expect(await panel.getByTestId("canonical-clinical-plan").count()).toBe(0); expect(await panel.textContent()).not.toContain("لا توجد خطط مسجلة");
  } finally { await context.close(); }
});
it("browser and HTTP: revoked permission removes clinical values and denies a fresh login", async () => {
  const context = await journey.browser.newContext(), original = (await journey.db.query("SELECT permissions FROM users WHERE id=$1", [journey.ids.all])).rows[0].permissions;
  try {
    const stale = await journey.login("all"), page = await context.newPage(), panel = await openPlans(page, "all");
    await journey.db.query("UPDATE users SET permissions=jsonb_set(jsonb_set(permissions::jsonb,'{revision}','2'),'{grants,clinical.plans.view}','false')::text WHERE id=$1", [journey.ids.all]);
    await panel.getByRole("button", { name: "تحديث الخطط السريرية" }).click(); await panel.getByRole("alert").waitFor(); expect(await panel.getByTestId("canonical-clinical-plan").count()).toBe(0);
    expect((await journey.api(`/api/patients/${ids.patient}/plans`, stale.cookie)).status).toBe(401);
    expect((await journey.api(`/api/patients/${ids.patient}/plans`, (await journey.login("all")).cookie)).status).toBe(403);
  } finally { await context.close(); await journey.db.query("UPDATE users SET permissions=$1 WHERE id=$2", [original, journey.ids.all]); }
});
it("browser: a delayed response cannot restore the closed panel", async () => {
  const context = await journey.browser.newContext(); let release!: () => void, reached!: () => void, finished!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { reached = resolve; }), done = new Promise<void>(resolve => { finished = resolve; });
  try {
    const page = await context.newPage(), panel = await openPlans(page); let first = true;
    await page.route(`**/api/patients/${ids.patient}/plans`, async route => { if (!first) { await route.continue(); return; } first = false;
      try { const response = await route.fetch(); reached(); await held; await route.fulfill({ response }).catch(() => undefined); } finally { finished(); } });
    await panel.getByRole("button", { name: "تحديث الخطط السريرية" }).click(); await ready;
    await page.getByRole("button", { name: "إغلاق الخطط السريرية" }).click(); release(); await done;
    expect(await page.getByTestId("canonical-clinical-plans").count()).toBe(0);
    await page.getByRole("button", { name: "عرض الخطط السريرية", exact: true }).click(); await panel.getByText("SYN recorded service", { exact: true }).waitFor();
  } finally { release(); await context.close(); }
});

it("browser: stored clinical instants use the clinic day on an American device, including refresh", async () => {
  const instant = "2026-10-31T22:30:00.000Z", label = "الأحد 01/11/2026";
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar", timezoneId: "America/Los_Angeles" });
  const old = (await journey.db.query("SELECT created_at,consent_at FROM treatment_plans WHERE id=$1", [ids.plan])).rows[0];
  const item = (await journey.db.query("SELECT done_at FROM plan_items WHERE id=$1", [ids.item])).rows[0];
  try {
    await journey.db.query("UPDATE treatment_plans SET created_at=$1,consent_at=$1 WHERE id=$2", [instant, ids.plan]);
    await journey.db.query("UPDATE plan_items SET done_at=$1 WHERE id=$2", [instant, ids.item]);
    const page = await context.newPage(), panel = await openPlans(page); expect(await panel.getByText(label, { exact: true }).count()).toBe(3);
    await panel.getByRole("button", { name: "تحديث الخطط السريرية", exact: true }).click(); await panel.getByText("SYN recorded service", { exact: true }).waitFor(); expect(await panel.getByText(label, { exact: true }).count()).toBe(3);
  } finally {
    await context.close(); await journey.db.query("UPDATE treatment_plans SET created_at=$1,consent_at=$2 WHERE id=$3", [old.created_at, old.consent_at, ids.plan]);
    await journey.db.query("UPDATE plan_items SET done_at=$1 WHERE id=$2", [item.done_at, ids.item]);
  }
});

it("HTTP: plan printing independently enforces account, prices, clinical and own scope", async () => {
 const path=`/print/plan/${ids.plan}`;
 const whole = await journey.api(path,(await journey.login("owner")).cookie);
 expect(whole.status).toBe(200); expect(await whole.text()).toContain("current-plan-financial-summary");
 for(const key of ["ledger","prices","money"] as const){
   const response=await journey.api(path,(await journey.login(key)).cookie);expect(response.status).toBe(200);
   const body=await response.text(); expect(body).toContain("canonical-partial-plan-print");
   expect(body).not.toMatch(/SYN clinical treatment plan|SYN saved clinical note|SYN recorded consent|SYN recorded service/);
   expect(body.includes("partial-plan-account")).toBe(key!=="prices");
   expect(body.includes("partial-plan-schedule")).toBe(key!=="ledger");
   expect(body).not.toContain("current-plan-financial-summary");
 }
 for(const key of ["own","none","adjacent","full"] as const){
   const denied=await journey.api(path,(await journey.login(key)).cookie);expect(denied.status).toBe(404);
   expect(await denied.text()).not.toContain("SYN clinical treatment plan");
 }
 const full=await journey.api(`/print/plan/${ids.fullPlan}`,(await journey.login("full")).cookie);
 expect(full.status).toBe(200);expect(await full.text()).toContain("current-plan-financial-summary");
 expect(await journey.ddlLog()).toEqual([]);
});

it("browser and HTTP: only admitted unused draft layout is writable; no money, foreign ID or stale layout overwrite",async()=>{
 const context=await journey.browser.newContext({viewport:{width:390,height:844},locale:"ar"});try{
 const page=await context.newPage(),editor=await journey.login("editor"),viewer=await journey.login("all");
 const path=`/api/patients/${ids.draftPatient}/plans`,command=`/api/plans/${ids.draftPlan}/items`;
 const viewOnly=await (await journey.api(path,viewer.cookie)).json();
 expect(viewOnly.plans[0].items[0]).not.toHaveProperty("layoutEditable");
 const before=await (await journey.api(path,editor.cookie)).json();
 expect(before.plans[0].items[0]).toMatchObject({id:ids.draftItem,layoutEditable:true});
 expect(JSON.stringify(before)).not.toMatch(/40000|Minor|price|currency|billing|installment|invoice|payment/i);
 const send=(cookie:string, itemId:number,sessionCount:number,expectedLayout?:object)=>journey.api(command,cookie,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({itemId,sessionCount,expectedLayout})});
 expect((await send(viewer.cookie,ids.draftItem,3)).status).toBe(403);
 expect((await send(editor.cookie,ids.item,3)).status).toBe(409);
 await journey.browserLogin(page,"editor");await page.goto(`${journey.baseUrl}/patients/${ids.draftPatient}?tab=treatment&sub=plans`);
 const panel=page.getByTestId("canonical-clinical-plans");await page.getByRole("button",{name:"عرض الخطط السريرية",exact:true}).click();
 await panel.getByRole("button",{name:"تعديل ترتيب المسودة",exact:true}).click();
 const form=panel.getByTestId("canonical-plan-layout-editor");
 await form.getByLabel("رقم الزيارة المخططة").fill("2");await form.getByLabel("عدد الجلسات المطلوبة").fill("3");await form.getByLabel("ملاحظة البند").fill("SYN draft note");
 await form.getByRole("button",{name:"حفظ ترتيب المسودة",exact:true}).click();
 await panel.getByTestId("canonical-plan-layout-notice").waitFor();expect(await panel.getByTestId("canonical-plan-layout-notice").textContent()).toBe("تم حفظ ترتيب البند.");
 expect((await journey.db.query("SELECT planned_visit_number,session_count,note,unit_price_minor::int AS price FROM plan_items WHERE id=$1",[ids.draftItem])).rows[0]).toEqual({planned_visit_number:2,session_count:3,note:"SYN draft note",price:40000});
 expect((await send(editor.cookie,ids.draftItem,4,{plannedVisitNumber:1,sessionCount:1,note:null})).status).toBe(409);
 // A lost response is never sent again automatically.
 await panel.getByRole("button",{name:"تعديل ترتيب المسودة",exact:true}).click();
 await form.getByLabel("عدد الجلسات المطلوبة").fill("4");
 let requests=0;await page.route(`**/api/plans/${ids.draftPlan}/items`,async route=>{requests++;await route.abort();});
 await form.getByRole("button",{name:"حفظ ترتيب المسودة",exact:true}).click();
 await panel.getByTestId("canonical-plan-layout-notice").waitFor();expect(await panel.getByTestId("canonical-plan-layout-notice").textContent()).toContain("لم يُعَد إرسال الطلب تلقائيًا");expect(requests).toBe(1);
 expect((await journey.db.query("SELECT session_count FROM plan_items WHERE id=$1",[ids.draftItem])).rows[0].session_count).toBe(3);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }finally{await context.close();}
});
