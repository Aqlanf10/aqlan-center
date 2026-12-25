import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
const state = vi.hoisted(() => ({ cursor: 0, role: "accountant", plans: [] as unknown[],canonical:false,capabilities:[] as string[],coverage:null as null|{returned:number;total:number;complete:boolean} }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
 useState: (value: unknown) => { const n=state.cursor++; return [n===0?state.plans:n===1?state.coverage:n===2?false:value,vi.fn()]; },
 useRef:(value:unknown)=>({current:value}),
 useMemo: (fn:()=>unknown)=>fn(), useCallback:(fn:unknown)=>fn, useEffect:()=>{},
}));
vi.mock('@/components/SettingsProvider',()=>({useClinicName:()=> 'Synthetic clinic',useClinicToday:()=>'2026-01-15',useSetting:()=>''}));
vi.mock('@/components/SessionProvider',()=>({useSession:()=>({role:state.role,canonical:state.canonical,patientScope:'all',capabilities:state.capabilities})}));
vi.mock('@/components/FinanceNavigation',()=>({FinanceNavigation:()=>null}));
vi.mock('@/components/PageHeader',()=>({PageHeader:()=>null}));
import PlansPage from '../app/finance/plans/page';
import { formatMoney } from '../lib/money';
function fixture(id:number,currency:string,amount:number){return {debtSource:'invoice',id,patientId:id,patientName:`Synthetic ${currency}`,patientPhone:null,title:`PLAN-${currency}`,baseCurrency:currency,totalMinor:amount,status:'active',progress:{totalMinor:amount,dueToDateMinor:amount,paidMinor:0,remainingMinor:amount,overdueMinor:amount,nextDueDate:'2026-01-01',nextDueAmountMinor:amount,paidCount:0,count:1}};}
beforeEach(()=>{state.cursor=0;state.role="accountant";state.canonical=false;state.capabilities=[];state.coverage=null;state.plans=[fixture(1,'SAR',10000),fixture(2,'YER',2500)];});
function fixturePage(){const page=PlansPage();return typeof page.type==="function"?page.type(page.props):page;}
function render(){const html=renderToStaticMarkup(fixturePage());return html;}
it('keeps native amounts and separates currency totals',()=>{
 const html=render();expect(html).toContain(formatMoney(10000,'SAR'));expect(html).toContain(formatMoney(2500,'YER'));
 expect(html).not.toContain(formatMoney(12500,'YER'));expect(html).not.toContain(formatMoney(10000,'YER'));
});it('uses the plan currency in reminder text without opening an external service',()=>{
 const open=vi.fn();vi.stubGlobal('window',{open});vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({})}));
 state.role='admin';state.plans=[{...fixture(1,'SAR',10000),patientPhone:'777123456'}];
 // This test only observes the client event; neither timestamp writes nor
 // WhatsApp navigation leave the test process.
 const find=(node:unknown):{props:{onClick:()=>void}}|undefined=>{
  if(Array.isArray(node)){for(const child of node){const result=find(child);if(result)return result;}return;}
  if(node&&typeof node==='object'&&'props' in node){const element=node as {props:{id?:string;children?:unknown;onClick:()=>void}};if(element.props.id==='plan-reminder-btn-1')return element;return find(element.props.children);}
 };
 const button=find(fixturePage());
 expect(button).toBeDefined();button!.props.onClick();
 const message=new URL(open.mock.calls[0][0]).searchParams.get("text");
 expect(message).toContain(formatMoney(10000,"SAR"));expect(message).not.toContain(formatMoney(10000,"YER"));vi.unstubAllGlobals();
});

it('excludes an unfunded draft1500 from proven debt and reminders alongside approved and invoice sources',()=>{
 state.role='admin';state.plans=[{...fixture(1,'YER',1000),debtSource:'approved_agreement'},fixture(2,'SAR',10000),{...fixture(3,'YER',1500),debtSource:null,patientPhone:'777123456',consentAt:null,title:'UNFUNDED-DRAFT'}];
 const html=render();expect(html).not.toContain(formatMoney(2500,'YER'));expect(html).not.toContain('plan-reminder-btn-3');expect(html).not.toContain('UNFUNDED-DRAFT');
});

it("governed installment view hides partial totals and all external actions; no money grant, no page",()=>{
 state.canonical=true;state.capabilities=["finance.invoices.view","finance.patient-ledger.view","appointments.create","messages.use"];state.coverage={returned:2,total:305,complete:false};state.plans=[fixture(1,"SAR",10000),fixture(2,"YER",2500)];
 const html=render();expect(html).toContain("عرض 2 من 305 خطة");expect(html).not.toContain("إجمالي الأقساط المتأخرة");expect(html).not.toContain("plans-batch-whatsapp-btn");expect(html).not.toContain("plan-reminder-btn-1");expect(html).not.toContain("wa.me");
 state.cursor=0;state.capabilities=["finance.patient-ledger.view"];expect(render()).toContain("لا تملك صلاحية عرض الأقساط المالية");
});
