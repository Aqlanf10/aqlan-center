/** Real built-app, synthetic PostgreSQL records: accounting authority and scoped debt read. */
import { afterAll,beforeAll,expect,it } from "vitest";
import { openCanonicalJourney,type CanonicalJourney,type JourneyAccount } from "./_canonical-journey-harness";
const ACCOUNTS={
  owner:{username:"syn-daily-fin-owner",role:"admin",display:"مالك اصطناعي"},
  reader:{username:"syn-daily-fin-reader",role:"accountant",display:"محاسب القراءة",grants:{"reports.financial.view":true}},
  writer:{username:"syn-daily-fin-writer",role:"accountant",display:"محاسب القيد",grants:{"reports.financial.view":true,"finance.journal.post":true}},
  receptor:{username:"syn-daily-fin-reception",role:"reception",display:"استقبال",patientScope:"all",grants:{"reports.financial.view":true}},
  buyer:{username:"syn-daily-fin-buyer",role:"accountant",display:"مسؤول المورد",grants:{"finance.suppliers.view":true,"finance.payables.record":true,"finance.expenses.create":true,"finance.expenses.view":true}},
  supplierRead:{username:"syn-daily-fin-supplier-ro",role:"accountant",display:"قراءة المورد",grants:{"finance.suppliers.view":true}},
  installmentReader:{username:"syn-daily-fin-installment",role:"accountant",display:"قراءة الأقساط الاصطناعية",patientScope:"all",grants:{"finance.invoices.view":true,"finance.patient-ledger.view":true,"appointments.create":true,"messages.use":true}},
  openingPatientReader:{username:"syn-daily-fin-opening-patient",role:"accountant",display:"قراءة أرصدة المرضى",patientScope:"all",grants:{"finance.reconciliation.view":true}},
  openingPartyEditor:{username:"syn-daily-fin-opening-party",role:"accountant",display:"أرصدة الجهات",patientScope:"none",grants:{"finance.patient-ledger.view":true,"finance.opening-balances.manage":true}},
  labMappingEditor:{username:"syn-daily-fin-labmap",role:"accountant",display:"محرر ربط المعمل",grants:{"finance.reconciliation.view":true,"finance.reconciliation.manage":true}},
  reconcileRead:{username:"syn-daily-fin-reconcile-ro",role:"accountant",display:"قراءة المطابقة",grants:{"finance.reconciliation.view":true}},
  reconcileOperator:{username:"syn-daily-fin-reconcile",role:"accountant",display:"مُطابق الصندوق",grants:{"finance.reconciliation.view":true,"finance.shifts.view":true,"finance.shifts.operate":true}},
  priceRead:{username:"syn-daily-fin-price-ro",role:"accountant",display:"قراءة الأسعار",grants:{"finance.service-prices.view":true}},
  priceEdit:{username:"syn-daily-fin-price-edit",role:"reception",display:"تحرير الأسعار",grants:{"finance.service-prices.view":true,"finance.service-prices.edit":true}},
  own:{username:"syn-daily-fin-doctor",role:"doctor",display:"طبيب نطاقه",doctor:true,patientScope:"own",grants:{"finance.patient-ledger.view":true}},
} as const satisfies Readonly<Record<string,JourneyAccount>>;
type Key=keyof typeof ACCOUNTS;
let j:CanonicalJourney<Key>;
let mine=0,theirs=0,supplier=0,labMappingId=0;
beforeAll(async()=>{
  j=await openCanonicalJourney({portOffset:303,accounts:ACCOUNTS,ownerKey:"owner",async seed(q,_ids,parties){
    labMappingId=(await q.query("INSERT INTO parties(name,kind) VALUES('SYN daily lab mapping','lab') RETURNING id")).rows[0].id;
    supplier=(await q.query("INSERT INTO parties(name,kind) VALUES('SYN daily supplier','supplier') RETURNING id")).rows[0].id;
    for(const [n,doctor] of [[1,parties.own],[2,null]] as const){
      const id=(await q.query("INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,$2,$3) RETURNING id",["SYN-DAILY-FIN-"+n,n===1?"مدين ضمن النطاق":"مدين خارج النطاق",doctor])).rows[0].id;
      if(n===1)mine=id; else theirs=id;
      await q.query("INSERT INTO patient_opening_balances(patient_id,currency,amount_minor,as_of_date,note,created_by) VALUES($1,'YER',$2,'2026-01-01','SYN','synthetic')",[id,n===1?3000:8000]);
    }
    await q.query("INSERT INTO treatment_plans(patient_id,title,total_minor,base_currency,start_date,created_by) VALUES($1,'SYN installment plan',10000,'YER','2026-01-01','synthetic')",[mine]);
  }});
},300_000);
afterAll(async()=>{await j?.close()},60_000);
it("accounting: read-only, denied receptionist and a balanced manual post use explicit grants",async()=>{
  const denied=await j.login("receptor");
  expect((await j.api("/api/accounting",denied.cookie)).status).toBe(403);
  const before=await j.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action='journal.manual'");
  for(const role of ["reader","writer"] as const){
    const c=await j.browser.newContext({viewport:{width:role==="reader"?390:1280,height:900},locale:"ar"});try{
      const page=await c.newPage();await j.browserLogin(page,role);
      await page.locator('a[href="/finance/accounting"]:visible').first().click();
      const main=page.getByTestId("canonical-accounting-workspace");
      await main.getByRole("button",{name:"ميزان المراجعة",exact:true}).waitFor();
      await main.getByRole("button",{name:"دفتر الأستاذ",exact:true}).click();
      expect(await main.getByRole("button",{name:"فحص توازن الميزانية الآن"}).count()).toBe(0);
      if(role==="reader")expect(await main.getByRole("button",{name:"قيد يدوي"}).count()).toBe(0);
      else {
        await main.getByRole("button",{name:"قيد يدوي"}).click();
        await main.getByLabel("بيان القيد").fill("Synthetic balanced journal");
        await main.getByLabel("الحساب",{exact:true}).nth(0).selectOption("5901");
        await main.getByLabel("الحساب",{exact:true}).nth(1).selectOption("2101");
        await main.getByLabel("المبلغ",{exact:true}).nth(0).fill("300");
        await main.getByLabel("المبلغ",{exact:true}).nth(1).fill("300");
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/accounting"&&r.request().method()==="POST");
        await main.locator('button[type="submit"]').click();
        expect((await response).status()).toBe(201);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    } finally {await c.close()}
  }
  expect((await j.db.query("SELECT count(*)::int AS n FROM audit_log WHERE action='journal.manual'")).rows[0].n).toBe(before.rows[0].n+1);
});
it("debt list only reads the granted patient's rows and shows no false clinic-wide total",async()=>{
  const own=await j.login("own"), no=await j.login("receptor");
  const r=await j.api("/api/finance/debts",own.cookie);expect(r.status).toBe(200);
  const result=await r.json();expect(result.rows.map((x:{patientId:number})=>x.patientId)).toEqual([mine]);
  expect(result.rows.some((x:{patientId:number})=>x.patientId===theirs)).toBe(false);
  expect((await j.api("/api/finance/debts",no.cookie)).status).toBe(403);
  const c=await j.browser.newContext({viewport:{width:390,height:844},locale:"ar"});try{
    const page=await c.newPage();await j.browserLogin(page,"own");expect(await page.locator('a[href="/finance/accounting"]').count()).toBe(0);const nav=page.getByTestId("canonical-native-mobile-nav");
    const debtsLink=nav.locator('a[href="/finance/debts"]');
    if(!(await debtsLink.isVisible()))await nav.getByRole("button",{name:"المزيد",exact:true}).click();
    await debtsLink.click();
    const main=page.getByTestId("canonical-debts-workspace");await main.getByText("مدين ضمن النطاق",{exact:true}).waitFor();
    expect(await main.getByText("مدين خارج النطاق").count()).toBe(0);
    expect(await main.getByText(/إجمالي المديونية ضمن مرضاك/).count()).toBe(1);
    expect(await main.locator('a[href*="wa.me"]').count()).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  } finally {await c.close()}
  expect(await j.ddlLog()).toEqual([]);
});

it("party statement: create one liability, quote and settle exactly once, read-only supplier cannot write",async()=>{
  const owner=await j.login("owner");
  expect((await j.api("/api/shifts",owner.cookie,{method:"POST",body:JSON.stringify({opening:{YER:"1000",SAR:"0",USD:"0"}})})).status).toBe(201);
  const reader=await j.login("supplierRead");
  expect((await j.api("/api/payables",reader.cookie,{method:"POST",body:JSON.stringify({partyId:supplier,description:"denied synthetic liability",amount:"50",currency:"YER"})})).status).toBe(403);
  const c=await j.browser.newContext({viewport:{width:390,height:844},locale:"ar"});try{
    const page=await c.newPage();await j.browserLogin(page,"buyer");expect(await page.locator('a[href="/finance/accounting"]').count()).toBe(0);await page.locator('a[href="/finance/parties"]:visible').first().click();
    await page.getByTestId("party-native-balances").getByRole("link",{name:"SYN daily supplier",exact:true}).click();
    const main=page.getByTestId("canonical-party-statement");
    await main.getByRole("button",{name:/سجّل التزامًا/}).click();
    await main.getByLabel("البيان").fill("Synthetic supplier liability");
    await main.getByLabel("المبلغ",{exact:true}).fill("200");
    const created=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/payables"&&r.request().method()==="POST");
    await main.getByRole("button",{name:"احفظ",exact:true}).click();
    const response=await created;expect(response.status()).toBe(201);
    const payable=await response.json();expect(payable.partyId).toBe(supplier);
    await main.getByText("Synthetic supplier liability",{exact:true}).waitFor();
    await main.getByRole("button",{name:"سداد",exact:true}).click();
    const form=main.getByLabel("سداد الفاتورة");
    await form.getByLabel("المبلغ المدفوع").fill("200");
    const quoted=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/expenses/quote");
    await form.getByRole("button",{name:"معاينة",exact:true}).click();expect((await quoted).status()).toBe(200);
    const paid=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/expenses"&&r.request().method()==="POST");
    await form.getByRole("button",{name:"تأكيد الصرف",exact:true}).click();expect((await paid).status()).toBe(201);
    await main.getByText("مسدَّدة",{exact:true}).waitFor();
    expect((await j.db.query("SELECT count(*)::int n FROM expenses WHERE payable_id=$1",[payable.id])).rows[0].n).toBe(1);
    // Lost acknowledgment after the real synthetic write. Verify the UI refuses
    // replay, then replay the same quoted body directly to prove stale quote protection.
    await main.getByRole("button",{name:/سجّل التزامًا/}).click();
    await main.getByLabel("البيان").fill("Synthetic lost response liability");
    await main.getByLabel("المبلغ",{exact:true}).fill("100");
    const secondResponse=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/payables"&&r.request().method()==="POST");
    await main.getByRole("button",{name:"احفظ",exact:true}).click();
    const second=await (await secondResponse).json();
    const secondRow=main.locator("li").filter({hasText:"Synthetic lost response liability"});
    await secondRow.getByRole("button",{name:"سداد",exact:true}).click();
    const secondForm=main.getByLabel("سداد الفاتورة");
    await secondForm.getByLabel("المبلغ المدفوع").fill("100");
    await secondForm.getByRole("button",{name:"معاينة",exact:true}).click();
    await secondForm.getByText(/يُخصم من الفاتورة/).waitFor();
    let sentBody:unknown, committedStatus=0;
    await page.route("**/api/expenses",async route=>{
      if(route.request().method()!=="POST")return route.continue();
      sentBody=route.request().postDataJSON();
      const committed=await route.fetch(); committedStatus=committed.status();
      await route.abort();
    },{times:1});
    await secondForm.getByRole("button",{name:"تأكيد الصرف",exact:true}).click();
    await secondForm.getByRole("alert").filter({hasText:/لا تكرّر السداد/}).waitFor();
    expect(committedStatus).toBe(201);
    expect(await secondForm.getByRole("button",{name:"تأكيد الصرف"}).isDisabled()).toBe(true);
    expect(await secondForm.getByRole("button",{name:"معاينة"}).isDisabled()).toBe(true);
    const buyer=await j.login("buyer");
    const replay=await j.api("/api/expenses",buyer.cookie,{method:"POST",body:JSON.stringify(sentBody)});
    expect(replay.status).toBe(409);
    expect((await j.db.query("SELECT count(*)::int n FROM expenses WHERE payable_id=$1",[second.id])).rows[0].n).toBe(1);
    await secondForm.getByRole("button",{name:"إلغاء",exact:true}).click();
    await secondRow.getByText("مسدَّدة",{exact:true}).waitFor();
  }finally{await c.close()}
  const ro=await j.browser.newContext({viewport:{width:1280,height:900},locale:"ar"});try{
    const page=await ro.newPage();await j.browserLogin(page,"supplierRead");await page.goto(j.baseUrl+"/finance/parties/"+supplier);
    const main=page.getByTestId("canonical-party-statement");await main.getByText("Synthetic supplier liability",{exact:true}).waitFor();
    expect(await main.getByRole("button",{name:/سجّل التزامًا|سداد/}).count()).toBe(0);
    expect(await main.locator('a[href^="/print/voucher/"]').count()).toBe(0);
  }finally{await ro.close()}
});
it("shift reconciliation: read-only sees no operation, blind count removes expected balances, operator closes the same drawer",async()=>{
  const ro=await j.browser.newContext({viewport:{width:390,height:844},locale:"ar"});try{
    const page=await ro.newPage();await j.browserLogin(page,"reconcileRead");expect(await page.locator('a[href="/finance/parties"]').count()).toBe(0);await page.locator('a[href="/finance/reconciliation"]:visible').first().click();
    const main=page.getByTestId("canonical-reconciliation-workspace");await main.getByText("الرصيد النظري (المحسوب):",{exact:true}).first().waitFor();
    expect(await main.getByRole("button",{name:"جرد وإقفال الوردية"}).count()).toBe(0);
  }finally{await ro.close()}
  const act=await j.browser.newContext({viewport:{width:1280,height:900},locale:"ar"});try{
    const page=await act.newPage();await j.browserLogin(page,"reconcileOperator");await page.goto(j.baseUrl+"/finance/reconciliation");
    const main=page.getByTestId("canonical-reconciliation-workspace");await main.getByRole("button",{name:"جرد وإقفال الوردية"}).click();
    expect(await main.getByText("الرصيد النظري (المحسوب):",{exact:true}).count()).toBe(0);
    await main.getByLabel("المعدود YER").fill("700");await main.getByLabel("المعدود SAR").fill("0");await main.getByLabel("المعدود USD").fill("0");
    const closed=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/shifts"&&r.request().method()==="PATCH");
    await main.getByRole("button",{name:"تأكيد الإقفال والمطابقة"}).click();expect((await closed).status()).toBe(200);
    expect((await j.db.query("SELECT count(*)::int n FROM cashier_shifts WHERE status='open'")).rows[0].n).toBe(0);
  }finally{await act.close()}
  expect(await j.ddlLog()).toEqual([]);
});

it("FX translation, expense budgets and price catalogue use independent live capability controls",async()=>{
  for(const [actor,path,selector] of [
    ["reconcileRead","/finance/fx",'[data-testid="fx-SAR"]'],
    ["buyer","/finance/expense-categories",'[data-testid="expense-budget-manager"]'],
    ["priceRead","/finance/services","main"],
  ] as const){
    const c=await j.browser.newContext({viewport:{width:390,height:844},locale:"ar"});try{
      const page=await c.newPage();await j.browserLogin(page,actor);
      // Exercise the real mobile navigation, not an arbitrary matching landing
      // card that can sit beneath the fixed navigation bar.
      const nav=page.getByTestId("canonical-native-mobile-nav");
      const destination=nav.locator(`a[href="${path}"]`);
      if(!(await destination.isVisible()))await nav.getByRole("button",{name:"المزيد",exact:true}).click();
      await destination.click();
      await page.waitForURL(url=>url.pathname===path);
      const main=page.locator(selector).first();await main.waitFor();
      if(actor==="reconcileRead"){
        expect(await page.getByText(/غير مرحَّلة/).count()).toBeGreaterThan(0);
        expect(await page.getByRole("button",{name:/ترحيل|إعادة تقييم/}).count()).toBe(0);
      }else if(actor==="buyer"){
        expect(await main.getByRole("button",{name:"إضافة بند مصروف جديد"}).count()).toBe(0);
        expect(await main.getByRole("button",{name:"تصدير Excel"}).count()).toBe(0);
      }else{
        await page.getByRole("heading",{name:"دليل الخدمات وقائمة الأسعار"}).waitFor();
        expect(await page.getByRole("button",{name:"إضافة للدليل"}).count()).toBe(0);
        expect(await page.getByRole("button",{name:"تعديل السعر"}).count()).toBe(0);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    }finally{await c.close();}
  }
  const c=await j.browser.newContext({viewport:{width:1280,height:900},locale:"ar"});try{
    const page=await c.newPage();await j.browserLogin(page,"priceEdit");
    await page.locator('a[href="/finance/services"]:visible').first().click();
    await page.getByLabel("اسم الخدمة",{exact:true}).fill("Synthetic price entry from UI");
    await page.getByLabel("السعر",{exact:true}).fill("١٢٣٤");
    const created=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/services"&&r.request().method()==="POST");
    await page.getByRole("button",{name:"إضافة للدليل",exact:true}).click();
    expect((await created).status()).toBe(201);
    await page.getByText("Synthetic price entry from UI",{exact:true}).waitFor();
    expect((await j.db.query("SELECT price_minor::int AS n FROM services WHERE name=$1",["Synthetic price entry from UI"])).rows).toEqual([{n:1234}]);
    expect(await page.locator('a[href="/finance/fx"]').count()).toBe(0);
    expect(await page.locator('a[href="/finance/expense-categories"]').count()).toBe(0);
  }finally{await c.close();}
  expect(await j.ddlLog()).toEqual([]);
});

it("lab mapping page preserves base currency meaning, separates editing and holds unrelated workflows",async()=>{
  const denied=await j.login("reader");
  expect((await j.api("/api/finance/lab-accounting",denied.cookie)).status).toBe(403);
  for(const role of ["reconcileRead","labMappingEditor"] as const){
    const c=await j.browser.newContext({viewport:{width:role==="reconcileRead"?390:1280,height:900},locale:"ar"});try{
      const page=await c.newPage();await j.browserLogin(page,role);await page.goto(j.baseUrl+"/finance/lab-accounting");
      const main=page.locator("#lab-accounting-page"),input=main.getByPlaceholder("افتراضي: SYN daily lab mapping");
      await input.waitFor();expect(await main.getByText(/مكافئات محاسبية بعملة الأساس/).count()).toBe(1);
      expect(await main.getByRole("button",{name:"مطابقة RX"}).count()).toBe(0);
      expect(await main.getByRole("button",{name:"الاتفاقية"}).count()).toBe(0);
      expect(await main.getByRole("button",{name:"Excel",exact:true}).count()).toBe(0);
      if(role==="reconcileRead")expect(await input.isDisabled()).toBe(true);
      else{
        await input.fill("SYN new GL mapping");
        const tr=input.locator("xpath=ancestor::tr");const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/finance/lab-accounting"&&r.request().method()==="PATCH");
        await tr.getByRole("button",{name:"حفظ",exact:true}).click();expect((await response).status()).toBe(200);
        expect((await j.db.query("SELECT custom_account_name FROM parties WHERE id=$1",[labMappingId])).rows[0].custom_account_name).toBe("SYN new GL mapping");
      }
    }finally{await c.close()}
  }
});

it("opening balances loads exactly the admitted tab with no hidden unauthorized requests",async()=>{
  for(const [role,allowed,blocked] of [["openingPatientReader","/api/opening-balances","/api/party-openings"],["openingPartyEditor","/api/party-openings","/api/opening-balances"]] as const){
    const c=await j.browser.newContext({viewport:{width:390,height:900},locale:"ar"});try{
      const page=await c.newPage();await j.browserLogin(page,role);
      const observed:string[]=[];page.on("request",r=>observed.push(new URL(r.url()).pathname));
      const ready=page.waitForResponse(r=>new URL(r.url()).pathname===allowed);
      await page.goto(j.baseUrl+"/finance/opening");expect((await ready).status()).toBe(200);
      const tabs=page.getByRole("tab");expect(await tabs.count()).toBe(1);
      expect(await tabs.first().innerText()).toContain(role==="openingPatientReader"?"أرصدة المرضى":"ديون المعامل");
      expect(observed).not.toContain(blocked);
      const login=await j.login(role);expect(login.status).toBe(200);expect((await j.api(blocked,login.cookie)).status).toBe(403);
      if(role==="openingPartyEditor"){
        const outside=await j.api(`/api/patients/${mine}/ledger`,login.cookie);expect(outside.status).toBe(403);expect(outside.headers.get("cache-control")).toContain("no-store");
      }
    }finally{await c.close()}
  }
});

it("governed installment view requires both money groups and never calls an external reminder",async()=>{
  const c=await j.browser.newContext({viewport:{width:390,height:900},locale:"ar"});try{
    const page=await c.newPage();await j.browserLogin(page,"installmentReader");const external:string[]=[];
    page.on("request",r=>{if(new URL(r.url()).hostname==="wa.me"||new URL(r.url()).pathname==="/api/plans/reminders")external.push(r.url());});
    const ready=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/plans");await page.goto(j.baseUrl+"/finance/plans");expect((await ready).status()).toBe(200);
    await page.locator("#plans-filter-all").click();await page.locator("#plans-installments-table").waitFor();
    expect(await page.locator("#plans-batch-whatsapp-btn").count()).toBe(0);expect(await page.locator('[id^="plan-reminder-btn-"]').count()).toBe(0);expect(external).toEqual([]);
  }finally{await c.close()}
});
