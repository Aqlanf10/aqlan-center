import type { ReactElement, ReactNode } from "react";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import { CanonicalPatientLedger } from "../components/PatientLedger";
import { CollectPaymentModal } from "../components/CollectPaymentModal";
const runtime=vi.hoisted(()=>({cursor:0,states:[] as unknown[],refs:[] as {current:unknown}[],r:0,effects:[] as (()=>unknown)[],capabilities:["finance.patient-ledger.view"]}));
vi.mock("react",async original=>({...await original<typeof import("react")>(),
 useState:(v:unknown)=>{const i=runtime.cursor++;if(!(i in runtime.states))runtime.states[i]=typeof v==="function"?v():v;return[runtime.states[i],(value:unknown)=>{runtime.states[i]=typeof value==="function"?value(runtime.states[i]):value}]},
 useRef:(v:unknown)=>{const i=runtime.r++;return runtime.refs[i]??(runtime.refs[i]={current:v})},
 useCallback:(v:unknown)=>v,useEffect:(f:()=>unknown)=>runtime.effects.push(f),useLayoutEffect:()=>{},
}));
vi.mock("../components/SessionProvider",()=>({useSession:()=>({username:"SYN",role:"reception",canonical:true,patientScope:"all",capabilities:runtime.capabilities})}));
vi.mock("../components/CollectPaymentModal",()=>({CollectPaymentModal:()=>null}));
type Element=ReactElement<Record<string,unknown>>;
function render(){runtime.cursor=0;runtime.r=0;runtime.effects=[];const wrapper=CanonicalPatientLedger({patientId:901}) as Element;return (wrapper.type as (props:Record<string,unknown>)=>ReactNode)(wrapper.props)}
function text(node:ReactNode):string{return typeof node==="string"||typeof node==="number"?String(node):Array.isArray(node)?node.map(text).join(""):node&&typeof node==="object"&&"props" in node?text((node as Element).props.children as ReactNode):""}
function all(node:ReactNode):Element[]{return Array.isArray(node)?node.flatMap(all):node&&typeof node==="object"&&"props" in node?[node as Element,...all((node as Element).props.children as ReactNode)]:[]}
const invoice={id:11,patientId:901,invoiceNumber:"SYN-LEDGER-REF",status:"open",totalMinor:179,discountMinor:0,baseCurrency:"SAR",note:null,createdAt:"2026-01-01T00:00:00Z",items:[{id:1,description:"SYN CLINICAL ITEM",quantity:1,unitPriceMinor:179,totalMinor:179}]};
const zero={billedMinor:0,collectedMinor:0,openingMinor:0,dueMinor:0};
const account={invoices:[invoice],payments:[],plans:[],opening:null,baseCurrency:"YER",balance:zero,balances:{YER:zero,SAR:{...zero,billedMinor:179,dueMinor:179},USD:zero}};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
const fetchMock=vi.fn();
async function settle(){for(let i=0;i<20;i++)await Promise.resolve()}
async function start(){render();runtime.effects[0]();await settle();return render()}
const action=(tree:ReactNode,id:string)=>all(tree).find(n=>n.props["data-testid"]===id);
beforeEach(()=>{runtime.cursor=0;runtime.states=[];runtime.refs=[];runtime.r=0;runtime.effects=[];runtime.capabilities=["finance.patient-ledger.view"];fetchMock.mockReset();fetchMock.mockResolvedValue(json(account));vi.stubGlobal("fetch",fetchMock)});
afterEach(()=>vi.unstubAllGlobals());
it("ledger-only user sees the admitted invoice identity without invoice detail or print",async()=>{
 const tree=await start(),ref=action(tree,"account-invoice-reference");
 expect(text(ref)).toBe("SYN-LEDGER-REF");expect(text(tree)).not.toContain("SYN CLINICAL ITEM");
 expect(all(tree).some(e=>String(e.props.href).startsWith("/print/invoice/"))).toBe(false);
 expect(action(tree,"patient-account-collect")).toBeUndefined();
});
it("requires fresh account proof after a verified collect-only write acknowledgment, not hidden receipt details",async()=>{
 runtime.capabilities.push("finance.payments.collect");const initial=await start();(action(initial,"patient-account-collect")!.props.onClick as ()=>void)();
 let resolve!:(r:Response)=>void;fetchMock.mockImplementation(()=>new Promise(r=>{resolve=r}));
 const modal=all(render()).find(e=>e.type===CollectPaymentModal)!;
 (modal.props.onSuccess as (id:number)=>void)(701); const afterAck=render();
 expect(text(afterAck)).not.toContain("سُجّلت الدفعة وحُدّث حساب المريض.");
 resolve(json({...account,balances:{...account.balances,SAR:{...zero,billedMinor:179,collectedMinor:100,dueMinor:79}}}));await settle();const afterRefresh=render();
 expect(text(afterRefresh)).toContain("سُجّلت الدفعة وحُدّث حساب المريض.");
 expect(action(afterRefresh,"patient-account-collect")!.props.disabled).toBe(false);
 expect(all(afterRefresh).some(e=>String(e.props.href).startsWith("/print/receipt/"))).toBe(false);
 expect(fetchMock.mock.calls.every(([url])=>url==="/api/patients/901/ledger")).toBe(true);
});
it("withholds completed feedback on a refused account refresh and never repeats the payment",async()=>{
 runtime.capabilities.push("finance.payments.collect");const tree=await start();(action(tree,"patient-account-collect")!.props.onClick as ()=>void)();
 fetchMock.mockResolvedValue(json({message:"denied"},403));
 (all(render()).find(e=>e.type===CollectPaymentModal)!.props.onSuccess as (id:number)=>void)(701);await settle();
 const denied=render();expect(text(denied)).not.toContain("سُجّلت الدفعة وحُدّث حساب المريض.");expect(text(denied)).toContain("لا تكرّر التحصيل");expect(action(denied,"patient-account-collect")).toBeUndefined();
 expect(fetchMock.mock.calls.every(([url])=>url==="/api/patients/901/ledger")).toBe(true);
});
it("payment-list readers require the exact acknowledged row before successful account feedback",async()=>{
 runtime.capabilities.push("finance.payments.collect","finance.payments.view");
 const tree=await start();(action(tree,"patient-account-collect")!.props.onClick as ()=>void)();
 const payment={id:702,patientId:901,receiptNumber:"SYN-OTHER-RECEIPT",invoiceId:11,kind:"payment",amountMinor:100,currency:"SAR",exchangeRate:1,baseAmountMinor:100,method:"cash",note:null,createdAt:"2026-01-01T00:00:00Z",createdBy:"SYN"};
 fetchMock.mockResolvedValue(json({...account,payments:[payment]}));
 (all(render()).find(e=>e.type===CollectPaymentModal)!.props.onSuccess as (id:number)=>void)(701);await settle();
 const pending=render();expect(text(pending)).not.toContain("سُجّلت الدفعة وحُدّث حساب المريض.");expect(action(pending,"patient-account-collect")!.props.disabled).toBe(true);
 fetchMock.mockResolvedValue(json({...account,payments:[{...payment,id:701,receiptNumber:"SYN-EXACT-RECEIPT"}]}));
 const refresh=all(pending).find(e=>e.type==="button"&&text(e)==="تحديث الحساب")!;
 (refresh.props.onClick as ()=>void)();await settle();
 const confirmed=render();expect(text(confirmed)).toContain("سُجّلت الدفعة وحُدّث حساب المريض.");expect(action(confirmed,"patient-account-collect")!.props.disabled).toBe(false);
 expect(all(confirmed).some(e=>String(e.props.href).startsWith("/print/receipt/"))).toBe(false);
});
