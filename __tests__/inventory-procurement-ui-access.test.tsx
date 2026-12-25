import {type ReactElement,type ReactNode} from "react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type { SessionInfo } from "../components/SessionProvider";
const hooks = vi.hoisted(() => ({
  values: [] as unknown[], cursor: 0, changed: false,
  memo: new Map<number, { value: unknown; deps?: readonly unknown[] }>(),
  effects: new Map<number, { cleanup?: () => void; deps?: readonly unknown[] }>(),
  pending: [] as Array<() => void>, session:null as SessionInfo|null,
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
vi.mock("../components/SessionProvider",()=>({useSession:()=>hooks.session}));
vi.mock("../components/inventory/useInventoryCommand",()=>({useInventoryCommand:()=>({locked:false,busy:false,status:"idle",message:"",describe:()=>null,send:vi.fn(),retry:vi.fn(),refresh:vi.fn()})}));
import { ProcurementRequests } from "../components/inventory/ProcurementRequests";
import { ProcurementOperations } from "../components/inventory/ProcurementOperations";
const list={items:[{id:"syn",version:1,status:"submitted",document:{reason:"SYN purchase request",lines:[]},decision:null}],itemNames:{},hasMore:false};
const workbench={orders:[{id:"syn-order",document:{supplierPartyId:1,currency:"YER",lines:[]}}],suppliers:[],invoices:[],requests:[],hasMoreRequests:false,hasMoreOrders:false};
const fetchMock=vi.fn();
const response=(data:unknown,status=200)=>({status,ok:status>=200&&status<300,json:async()=>data}) as Response;
type Element=ReactElement<Record<string,unknown>>;
function nodes(node:ReactNode):Element[]{
 if(Array.isArray(node))return node.flatMap(nodes);
 if(!node||typeof node!=="object"||!("props" in node))return [];
 const el=node as Element;return [el,...nodes(el.props.children as ReactNode)];
}
function words(node:ReactNode):string{
 if(Array.isArray(node))return node.map(words).join("");
 if(typeof node==="string"||typeof node==="number")return String(node);
 return node&&typeof node==="object"&&"props" in node?words((node as Element).props.children as ReactNode):"";
}
function render(outer=ProcurementRequests){
 let tree!:ReactNode,rounds=0;
 do{if(++rounds>10)throw new Error("render did not settle");
 hooks.cursor=0;hooks.changed=false;
 const wrapper=outer();
 tree=(wrapper.type as (props:unknown)=>ReactNode)(wrapper.props);
 hooks.pending.splice(0).forEach(effect=>effect());
 }while(hooks.changed);
 return{tree,words:words(tree),nodes:nodes(tree)};
}
async function settle(outer=ProcurementRequests){for(let i=0;i<10;i++)await Promise.resolve();return render(outer);}
beforeEach(()=>{hooks.values=[];hooks.cursor=0;hooks.changed=false;hooks.memo.clear();hooks.effects.clear();hooks.pending=[];fetchMock.mockReset();vi.stubGlobal("fetch",fetchMock);});
afterEach(()=>{hooks.effects.forEach(effect=>effect.cleanup?.());vi.unstubAllGlobals();});
it("independent order-list view: no catalogue query or create form, and revoked data vanishes",async()=>{
 hooks.session={username:"SYN",role:"accountant",canonical:true,capabilities:["inventory.requests.view"]};
 fetchMock.mockResolvedValue(response(list));render();const view=await settle();
 expect(view.words).toContain("SYN purchase request");expect(view.words).not.toContain("طلب جديد");
 expect(fetchMock).toHaveBeenCalledTimes(1);expect(fetchMock.mock.calls[0][0]).toContain("offset=");
 hooks.session={...hooks.session,capabilities:[]};const revoked=render();
 expect(revoked.words).not.toContain("SYN purchase request");expect(fetchMock.mock.calls.length).toBe(1);
});
it("failed independent catalogue never blocks the request list or exposes a submit form",async()=>{
 hooks.session={username:"SYN",role:"assistant",canonical:true,capabilities:["inventory.requests.view","inventory.requests.create","inventory.references.view"]};
 fetchMock.mockImplementation(async(url:string)=>url.includes("view=catalog")?response({message:"SYN catalog failure"},403):response(list));
 render();const view=await settle();
 expect(view.words).toContain("SYN purchase request");expect(view.words).toContain("SYN catalog failure");expect(view.words).not.toContain("طلب جديد");
});
it("order viewer can inspect existing order, but mounts only separately granted receipt, order, quarantine, invoice, supplier panels",async()=>{
 hooks.session={username:"SYN",role:"accountant",canonical:true,capabilities:["inventory.orders.view","inventory.receipts.post"]};
 fetchMock.mockResolvedValue(response(workbench));render(ProcurementOperations);let view=await settle(ProcurementOperations);
 const select=view.nodes.find(n=>n.type==="button"&&words(n.props.children as ReactNode).includes("فحص واستلام ومطابقة"))!;
 (select.props.onClick as ()=>void)();
 view=render(ProcurementOperations);
 const componentNames=view.nodes.flatMap(n=>typeof n.type==="function"?[n.type.name]:[]);
 expect(componentNames).toContain("ReceiptForm");
 for(const name of ["OrderForm","QuarantineResolutionForm","InvoiceForm","SupplierFinancePanel"])expect(componentNames).not.toContain(name);
});
