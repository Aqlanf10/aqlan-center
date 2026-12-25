/** Real Chromium with the actual finance UI components at /finance and
 * /finance/commissions. Session/HTTP fixtures only; no DB or real auth claims. */
import {afterAll,beforeAll,it,expect} from 'vitest';
import {build} from 'esbuild';
import {createServer,type Server} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,type Browser,type Page,type Route} from 'playwright';
import type {SessionInfo} from '../../components/SessionProvider';
let server:Server,browser:Browser,base:string,temp:string;
const owner:SessionInfo={userId:101,username:'SYN-owner',role:'admin',canonical:true,isOwner:true,capabilities:[],patientScope:'all',appointmentScope:'all',clinicianPartyId:null};
const doctor:SessionInfo={userId:102,username:'SYN-doctor',role:'doctor',canonical:true,isOwner:false,capabilities:['finance.commissions.view-own'],patientScope:'own',appointmentScope:'none',clinicianPartyId:1,linkedClinician:true};
const row=(name='SYN own doctor',currency='YER',balance=1700)=>({doctorId:1,doctorName:name,commissionPercent:25,currency,accruedMinor:2200,earnedMinor:1700,paidMinor:0,dueMinor:1700,balanceMinor:balance,materialRateCostMinor:0,unratedCoveredMinor:0,netEarnedMinor:1700,materialRateApplied:false});
const summary=(personal=false,rows=[row()])=>({rows,isPersonalOnly:personal,baseCurrency:'YER'});
const json=(r:Route,data:unknown,status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
beforeAll(async()=>{
 temp=await mkdtemp('/tmp/classic-finance-browser-');
 await build({entryPoints:['__tests__/fixtures/classic-finance/entry.tsx'],outfile:join(temp,'app.js'),bundle:true,platform:'browser',format:'iife',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'},alias:{'next/link':join(process.cwd(),'__tests__/fixtures/classic-finance/next-link.tsx'),'next/navigation':join(process.cwd(),'__tests__/fixtures/classic-finance/next-navigation.ts')}});
 const js=await readFile(join(temp,'app.js'));
 server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(js);}else{res.setHeader('content-type','text/html; charset=utf-8');res.end('<html dir="rtl"><div id="root"></div><script src="/app.js"></script></html>');}});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+(server.address() as {port:number}).port;
 browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
},60000);
afterAll(async()=>{await browser?.close();if(server)await new Promise<void>(r=>server.close(()=>r()));if(temp)await rm(temp,{recursive:true,force:true});});
async function page(session:SessionInfo,respond:(r:Route,u:URL)=>Promise<void>){
 const p=await browser.newPage();await p.addInitScript(s=>{window.financeSession=s;},session);
 await p.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==base)return r.abort();if(!u.pathname.startsWith('/api/'))return r.continue();
  if(r.request().method()!=='GET')throw Error('No write is authorized by this UI fixture');
  if(u.pathname==='/api/auth/me')return json(r,await p.evaluate(()=>window.financeSession));
  await respond(r,u);
 });return p;
}
async function body(p:Page){return p.locator('body').innerText();}
it('finance entry keeps existing shift controls and restores only approved Classic section links',async()=>{
 const p=await page(owner,async(r,u)=>{expect(u.pathname).toBe('/api/shifts');await json(r,{open:null,drawer:null,canOperate:true,recent:[],projection:{patientScope:'all',payments:true,expenses:true,statusOnly:false}});});
 await p.goto(base+'/finance');await expect.poll(()=>p.getByRole('button',{name:'تأكيد فتح وردية جديدة'}).count()).toBe(1);
 await p.getByRole('button',{name:'كل الأقسام',exact:true}).click();
 expect(await p.locator('a[href="/finance/commissions"]').count()).toBe(1);
 expect(await p.locator('a[href="/finance/accounting"]').count()).toBe(1);
 expect(await p.locator('a[href="/finance/parties"]').count()).toBe(1);
 expect(await p.locator('a[href="/finance/reports"]').count()).toBe(1);
 await p.close();
});
it('Classic commission summary preserves separate currencies and navigates from the finance entry',async()=>{
 const p=await page(owner,async(r,u)=>{
  if(u.pathname==='/api/shifts')return json(r,{open:null,canOperate:false,recent:[],projection:{statusOnly:true}});
  expect(u.pathname).toBe('/api/finance/commissions');await json(r,summary(false,[row('SYN YER'),row('SYN SAR','SAR',2300)]));
 });
 await p.goto(base+'/finance');await p.getByRole('button',{name:'كل الأقسام',exact:true}).click();await p.locator('a[href="/finance/commissions"]').click();
 await expect.poll(()=>body(p)).toContain('SYN SAR');expect(await body(p)).toContain('SYN YER');
 expect(await p.getByRole('heading',{name:'عمولات الأطباء',exact:true}).count()).toBe(1);
 expect(await p.locator('a').filter({hasText:'اصرف من الصندوق بسند عمولة'}).count()).toBe(0);
 expect(await p.locator('a[href="/finance/parties"]').count()).toBe(1);
 const totals=p.locator('section').first();expect(await totals.innerText()).toContain('1,700');expect(await totals.innerText()).toContain('23.00');
 await p.close();
});
it('personal view and normal permission refresh remove previous clinic totals and detail selections',async()=>{
 let personal=false,deny=false;
 const p=await page(owner,async(r,u)=>{
  expect(u.pathname).toBe('/api/finance/commissions');
  if(deny)return json(r,{message:'synthetic denied'},403);
  if(u.searchParams.get('detail'))return json(r,{lines:[],rows:[{doctorId:1,doctorName:'SYN old doctor'}],unallocatedMaterials:[],serviceRateFindings:[],isPersonalOnly:personal});
  return json(r,summary(personal,[row(personal?'SYN own doctor':'SYN clinic doctor')]));
 });
 await p.goto(base+'/finance/commissions');await expect.poll(()=>body(p)).toContain('SYN clinic doctor');
 await p.getByRole('button',{name:/تفصيل العمولة/}).click();await expect.poll(()=>p.locator('[data-detail-state="ready"]').count()).toBe(1);
 personal=true;await p.evaluate(s=>window.setFinanceSession(s),doctor);
 await expect.poll(()=>body(p)).toContain('SYN own doctor');expect(await body(p)).not.toContain('SYN clinic doctor');
 expect(await p.locator('[data-detail-state="closed"]').count()).toBe(1);expect(await p.getByRole('heading',{name:'مستحقاتي وعمولاتي',exact:true}).count()).toBe(1);
 expect(await p.locator('a[href="/finance"]').count()).toBe(0);
 deny=true;await p.evaluate(s=>window.setFinanceSession({...s,capabilities:[]}),doctor);
 await expect.poll(()=>p.getByRole('alert').innerText()).toContain('غير مصرح');expect(await body(p)).not.toContain('SYN own doctor');
 await p.close();
});
it('ordinary date changes discard delayed old reads; failed new reads show no prior totals or false empty success',async()=>{
 let delayed:Route|undefined;
 const p=await page(owner,async(r,u)=>{
  if(u.searchParams.get('from')==='2026-12-01'&&!delayed){delayed=r;return;}
  if(u.searchParams.get('from')==='2026-11-01')return json(r,summary(false,[row('SYN November')]));
  return json(r,{message:'synthetic failure'},503);
 });
 await p.goto(base+'/finance/commissions');await expect.poll(()=>!!delayed).toBe(true);
 await p.getByRole('button',{name:'الشهر الماضي',exact:true}).click();await expect.poll(()=>body(p)).toContain('SYN November');
 await json(delayed!,summary(false,[row('SYN stale December')])).catch(()=>{});expect(await body(p)).not.toContain('SYN stale December');
 await p.getByRole('button',{name:'هذا الشهر',exact:true}).click();await expect.poll(()=>p.getByRole('alert').count()).toBe(1);
 expect(await body(p)).not.toContain('SYN November');expect(await body(p)).not.toContain('لا عمولات في هذه المدة');await p.close();
});
it('incomplete summary is refused without invented amounts',async()=>{
 const p=await page(doctor,async r=>json(r,{rows:[{doctorName:'SYN incomplete'}],isPersonalOnly:true,baseCurrency:'YER'}));
 await p.goto(base+'/finance/commissions');await expect.poll(()=>p.getByRole('alert').innerText()).toContain('تعذّر التحقق');expect(await body(p)).not.toContain('SYN incomplete');await p.close();
});
it('personal commission detail retains the exact existing statement-print entry',async()=>{
 const p=await page(doctor,async(r,u)=>json(r,u.searchParams.get('detail')
  ? {lines:[],rows:[{doctorId:1,doctorName:'SYN own doctor'}],unallocatedMaterials:[],serviceRateFindings:[],isPersonalOnly:true}
  : summary(true)));
 await p.goto(base+'/finance/commissions');await expect.poll(()=>body(p)).toContain('SYN own doctor');
 await p.getByRole('button',{name:/تفصيل العمولة/}).click();await expect.poll(()=>p.locator('[data-detail-state="ready"]').count()).toBe(1);
 expect(await p.locator('[data-print-link]').getAttribute('href')).toBe('/print/commission-statement/1?from=2026-12-01&to=2026-12-13');
 expect(await p.getByLabel('الطبيب',{exact:true}).count()).toBe(0);await p.close();
});
it('legacy commission controls remain available without enabling them by a governed admin label',async()=>{
 const legacy=await page({username:'SYN-legacy',role:'admin'},async r=>json(r,summary(false)));
 await legacy.goto(base+'/finance/commissions');await expect.poll(()=>body(legacy)).toContain('SYN own doctor');
 expect(await legacy.locator('a[href="/finance/parties"]').count()).toBe(1);expect(await legacy.getByRole('button',{name:/نسب خاصة بالحالات/}).count()).toBe(1);
 expect(await legacy.locator('a').filter({hasText:'اصرف من الصندوق بسند عمولة'}).count()).toBe(1);
 await legacy.close();
 const limited=await page({userId:103,username:'SYN-admin',role:'admin',canonical:true,isOwner:false,capabilities:['finance.commissions.view-all'],patientScope:'all',appointmentScope:'none',clinicianPartyId:null},async r=>json(r,summary(false)));
 await limited.goto(base+'/finance/commissions');await expect.poll(()=>body(limited)).toContain('SYN own doctor');
 expect(await limited.getByRole('button',{name:/نسب خاصة بالحالات/}).count()).toBe(0);
 await limited.getByRole('button',{name:'كل الأقسام',exact:true}).click();
 expect(await limited.locator('a[href="/finance/accounting"],a[href="/finance/parties"]').count()).toBe(0);
 expect(await limited.locator('a').filter({hasText:'اصرف من الصندوق بسند عمولة'}).count()).toBe(0);await limited.close();
});
