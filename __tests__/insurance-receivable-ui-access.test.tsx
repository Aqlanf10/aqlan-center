import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
const hooks = vi.hoisted(() => ({
  values: [] as unknown[], cursor: 0, changed: false,
  memo: new Map<number, { value: unknown; deps?: readonly unknown[] }>(),
  effects: new Map<number, { cleanup?: () => void; deps?: readonly unknown[] }>(),
  pending: [] as Array<() => void>,
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => a && b
    && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const memo = (compute: () => unknown, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.memo.get(index);
    if (previous && same(previous.deps, deps)) return previous.value;
    const value = compute(); hooks.memo.set(index, { value, deps }); return value;
  };
  return { ...react,
    useState: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = typeof initial === "function" ? initial() : initial;
      return [hooks.values[index], (update: unknown) => {
        const next = typeof update === "function" ? update(hooks.values[index]) : update;
        if (!Object.is(next, hooks.values[index])) hooks.changed = true;
        hooks.values[index] = next;
      }];
    },
    useRef: (initial: unknown) => {
      const index = hooks.cursor++;
      if (!(index in hooks.values)) hooks.values[index] = { current: initial };
      return hooks.values[index];
    },
    useMemo: memo,
    useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = hooks.cursor++;
      const previous = hooks.effects.get(index);
      if (previous && same(previous.deps, deps)) return;
      hooks.pending.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        hooks.effects.set(index, { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined });
      });
    },
  };
});
vi.mock("next/link",()=>({default:({href,children}:{href:string;children:ReactNode})=>createElement("a",{href},children)}));
import { InsuranceReceivablesWorkspace } from "../components/finance/InsuranceReceivablesWorkspace";
const company={id:1,name:"SYN insurer",code:"SYN",defaultCurrency:"USD",defaultCoveragePercent:80,receivableAccountCode:"1202",settlementAssetAccountCode:"1111",isActive:true};
const bucket={currency:"USD",approvalCount:2,approvedMinor:40000,collectedMinor:10000,refundedMinor:0,netCollectedMinor:10000,remainingMinor:30000};
const approval={id:11,patientId:1,patientName:"SYN own patient",patientNumber:"SYN-1",approvalNumber:"SYN-APP-11",approvalDate:"2026-12-01",approvedMinor:20000,insurerCollectedMinor:0,insurerRemainingMinor:20000,currency:"USD",status:"active",recordedBy:"SYN"};
const other={...approval,id:12,patientId:2,patientName:"SYN other patient",approvalNumber:"SYN-APP-12"};
const payment={id:13,approvalId:11,patientId:1,receiptNumber:"SYN-PAY-13",paymentDate:"2026-12-02",kind:"payment",method:"transfer",amountMinor:10000,currency:"USD",recordedBy:"SYN"};
const report={statements:[{company,byCurrency:[bucket],approvals:[approval,other],payments:[payment]}],totalsByCurrency:[bucket],pagination:{approvals:{offset:0,limit:100,total:502},payments:{offset:0,limit:100,total:503}},actionAccess:{collectApprovalIds:[11],voidApprovalIds:[11],refundPaymentIds:[13]}};
const fetchMock=vi.fn();
const response=(data:unknown,status=200)=>({status,ok:status>=200&&status<300,json:async()=>data}) as Response;
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(yes=>resolve=yes);return{promise,resolve};}
type Element=ReactElement<Record<string,unknown>>;
function nodes(node:ReactNode):Element[]{
  if(Array.isArray(node))return node.flatMap(nodes);
  if(!node||typeof node!=="object"||!("props" in node))return [];
  const el=node as Element;return [el,...nodes(el.props.children as ReactNode)];
}
let grants={canCollect:true,canRefund:true,canVoid:true};
function render(){
  let tree!:ReactElement,rounds=0;
  do{
    if(++rounds>10)throw new Error("render did not settle");
    hooks.cursor=0;hooks.changed=false;
    tree=InsuranceReceivablesWorkspace({isAdmin:false,canonical:true,todayIso:"2026-12-02",...grants});
    hooks.pending.splice(0).forEach(effect=>effect());
  }while(hooks.changed);
  return {html:renderToStaticMarkup(tree),nodes:nodes(tree)};
}
async function settle(){for(let i=0;i<10;i++)await Promise.resolve();return render();}
beforeEach(()=>{hooks.values=[];hooks.cursor=0;hooks.changed=false;hooks.memo.clear();hooks.effects.clear();hooks.pending=[];fetchMock.mockReset();vi.stubGlobal("fetch",fetchMock);grants={canCollect:true,canRefund:true,canVoid:true};});
afterEach(()=>{hooks.effects.forEach(effect=>effect.cleanup?.());vi.unstubAllGlobals();});
function buttons(view:ReturnType<typeof render>,label:string){return view.nodes.filter(n=>n.type==="button"&&renderToStaticMarkup(n).includes(label));}
it("shows independently granted record actions only for IDs admitted by the same report snapshot",async()=>{
 fetchMock.mockResolvedValueOnce(response(report));render();const view=await settle();
 expect(view.html).toContain('data-testid="insurer-summary-USD"');
 expect(view.html).not.toContain("إضافة سريعة");
 expect(buttons(view,"تحصيل")).toHaveLength(1);expect(buttons(view,"إلغاء")).toHaveLength(1);expect(buttons(view,"مرتجع")).toHaveLength(1);
 grants={canCollect:false,canRefund:false,canVoid:true};
 const revoked=render();expect(buttons(revoked,"تحصيل")).toHaveLength(0);expect(buttons(revoked,"مرتجع")).toHaveLength(0);expect(buttons(revoked,"إلغاء")).toHaveLength(1);
});
it("hides totals on filter change and rejects stale older completion after denial",async()=>{
 const old=deferred<Response>();fetchMock.mockReturnValueOnce(old.promise);render();
 const newer=deferred<Response>();fetchMock.mockReturnValueOnce(newer.promise);
 const filter=render().nodes.find(n=>n.type==="select"&&n.props["aria-label"]==="تصفية حسب العملة")!;
 (filter.props.onChange as (e:unknown)=>void)({target:{value:"SAR"}});
 expect(render().html).not.toContain('data-testid="insurer-summary-USD"');
 newer.resolve(response({message:"SYN denied"},403));expect((await settle()).html).toContain("SYN denied");
 old.resolve(response(report));const view=await settle();
 expect(view.html).not.toContain('data-testid="insurer-summary-USD"');expect(view.html).not.toContain("لا توجد موافقات تأمين موثّقة بعد");
});
it("never trusts the legacy isAdmin label or missing canonical action-access metadata",async()=>{
 fetchMock.mockResolvedValueOnce(response({...report,actionAccess:undefined}));render();
 const view=await settle();expect(view.html).not.toContain('data-testid="insurer-summary-USD"');expect(buttons(view,"تحصيل")).toHaveLength(0);
});


it("keeps complete totals distinct from independent bounded history pages and suppresses previous page while pending",async()=>{
 fetchMock.mockResolvedValueOnce(response(report));render();
 const view=await settle();expect(view.html).toContain("الإجماليات أعلاه تشمل جميع السجلات المطابقة");
 // Page controller is a real child; invoke the approvals pager onPage callback.
 const pager=view.nodes.find(n=>typeof n.type==="function"&&n.type.name==="ReceivablePager"&&n.props.label==="الموافقات")!;
 const next=deferred<Response>();fetchMock.mockReturnValueOnce(next.promise);
 (pager.props.onPage as (n:number)=>void)(100);
 expect(render().html).not.toContain('data-testid="insurer-summary-USD"');
 expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("approvalOffset=100");
 expect(fetchMock.mock.calls.at(-1)?.[0]).not.toContain("paymentOffset");
 next.resolve(response({...report,pagination:{...report.pagination,approvals:{offset:100,limit:100,total:502}},statements:[{...report.statements[0],approvals:[other]}]}));
 const current=await settle();expect(current.html).toContain('data-testid="insurer-summary-USD"');
 expect(current.html).toContain("من 502");expect(current.html).toContain("من 503");
});
