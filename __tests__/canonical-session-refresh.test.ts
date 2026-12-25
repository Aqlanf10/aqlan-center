import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {canonicalProjection, sameCanonicalProjection, watchCanonicalSession, CANONICAL_VERIFY_MS, CANONICAL_VERIFY_TIMEOUT_MS} from "../lib/canonical-session-refresh";

const view={canonical:true,id:5,username:"synthetic",role:"reception",isOwner:false,capabilities:["b","a"],patientScope:"own",appointmentScope:"all",doctorPartyId:null};
const base=canonicalProjection(view)!;
const response=(body:unknown=view,status=200)=>new Response(JSON.stringify(body),{status});
const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
const deferred=()=>{let resolve!:(r:Response)=>void;const promise=new Promise<Response>(r=>{resolve=r});return {resolve,promise};};

function fixture(){
  const windowEvents=new EventTarget(),documentEvents=new EventTarget();
  let hidden=false, online=true;
  const fetchStatus=vi.fn<(signal:AbortSignal)=>Promise<Response>>().mockImplementation(async()=>response());
  const callbacks={onUnavailable:vi.fn(),onResumed:vi.fn(),onInvalid:vi.fn()};
  const watch=watchCanonicalSession(base,callbacks,{windowEvents,documentEvents,visible:()=>!hidden,online:()=>online,fetchStatus,now:Date.now});
  return {callbacks,fetchStatus,watch,windowEvents,documentEvents,visible:(v:boolean)=>{hidden=!v;documentEvents.dispatchEvent(new Event("visibilitychange"));},
    online:(v:boolean)=>{online=v;windowEvents.dispatchEvent(new Event(v?"online":"offline"));}};
}
beforeEach(()=>vi.useFakeTimers());
afterEach(()=>vi.useRealTimers());

describe("canonical projection watch, read only",()=>{
  it("compares exact independent scopes and clinician, unordered grants; malformed projection is no authority",()=>{
    expect(sameCanonicalProjection(base,canonicalProjection({...view,capabilities:["a","b"]})!)).toBe(true);
    expect(sameCanonicalProjection(base,canonicalProjection({...view,appointmentScope:"own"})!)).toBe(false);
    expect(sameCanonicalProjection(base,canonicalProjection({...view,doctorPartyId:8})!)).toBe(false);
    expect(canonicalProjection({...view,doctorPartyId:undefined})).toBeNull();
    expect(canonicalProjection({...view,capabilities:[1]})).toBeNull();
  });
  it("waits for interval, same payload produces no state transition; no hidden-tab polling",async()=>{
    const f=fixture();
    try{
      expect(f.fetchStatus).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(CANONICAL_VERIFY_MS);await flush();
      expect(f.fetchStatus).toHaveBeenCalledTimes(1);
      expect(f.callbacks.onResumed).not.toHaveBeenCalled();
      expect(f.callbacks.onInvalid).not.toHaveBeenCalled();
      f.visible(false);await vi.advanceTimersByTimeAsync(2*CANONICAL_VERIFY_MS);
      expect(f.fetchStatus).toHaveBeenCalledTimes(1);
      f.visible(true);await flush();expect(f.fetchStatus).toHaveBeenCalledTimes(2);
    } finally{f.watch.stop();}
  });
  it("coalesces focus/visibility/timer while a request is active and ignores late completion after stop",async()=>{
    const f=fixture(), pending=deferred();f.fetchStatus.mockReturnValueOnce(pending.promise);
    f.watch.check();f.windowEvents.dispatchEvent(new Event("focus"));f.documentEvents.dispatchEvent(new Event("visibilitychange"));
    expect(f.fetchStatus).toHaveBeenCalledTimes(1);
    const signal=f.fetchStatus.mock.calls[0][0];f.watch.stop();
    expect(signal.aborted).toBe(true);pending.resolve(response(null,401));await flush();
    expect(f.callbacks.onInvalid).not.toHaveBeenCalled();
  });
  it("503/offline pauses without invalidation and exact proof resumes once; no destructive retry",async()=>{
    const f=fixture();try{
      f.fetchStatus.mockResolvedValueOnce(response({message:"offline"},503));f.watch.check();await flush();
      expect(f.callbacks.onUnavailable).toHaveBeenCalledTimes(1);expect(f.callbacks.onInvalid).not.toHaveBeenCalled();
      f.online(false);f.watch.check();await vi.advanceTimersByTimeAsync(CANONICAL_VERIFY_MS);expect(f.fetchStatus).toHaveBeenCalledTimes(1);
      f.online(true);await flush();expect(f.callbacks.onResumed).toHaveBeenCalledTimes(1);
      f.watch.check();await flush();expect(f.callbacks.onResumed).toHaveBeenCalledTimes(1);
    }finally{f.watch.stop();}
  });
  it("timeout aborts a stalled fetch and ignores late reply; retry proves same subject",async()=>{
    const f=fixture(),pending=deferred();
    try{
      f.fetchStatus.mockReturnValueOnce(pending.promise);f.watch.check();
      const signal=f.fetchStatus.mock.calls[0][0];await vi.advanceTimersByTimeAsync(CANONICAL_VERIFY_TIMEOUT_MS);
      expect(signal.aborted).toBe(true);expect(f.callbacks.onUnavailable).toHaveBeenCalledTimes(1);
      f.watch.check();await flush();expect(f.callbacks.onResumed).toHaveBeenCalledTimes(1);
      pending.resolve(response(null,401));await flush();expect(f.callbacks.onInvalid).not.toHaveBeenCalled();
    }finally{f.watch.stop();}
  });
  it.each([401,403])("confirmed denial %i permanently stops the old watcher",async status=>{
    const f=fixture();f.fetchStatus.mockResolvedValueOnce(response({},status));f.watch.check();await flush();
    expect(f.callbacks.onInvalid).toHaveBeenCalledTimes(1);
    f.watch.check();await vi.advanceTimersByTimeAsync(2*CANONICAL_VERIFY_MS);
    expect(f.fetchStatus).toHaveBeenCalledTimes(1);expect(f.callbacks.onResumed).not.toHaveBeenCalled();
  });
  it("different principal or grants never acquire new authority in a mounted page",async()=>{
    for(const changed of [{...view,id:6},{...view,capabilities:["a"]},{...view,patientScope:"all"},{...view,canonical:false}]){
      const f=fixture();f.fetchStatus.mockResolvedValueOnce(response(changed));f.watch.check();await flush();
      expect(f.callbacks.onInvalid).toHaveBeenCalledTimes(1);expect(f.callbacks.onResumed).not.toHaveBeenCalled();
    }
  });
  it("externally held page resumes only after a current projection",async()=>{
    const f=fixture();try{f.watch.holdAndCheck();await flush();expect(f.callbacks.onUnavailable).toHaveBeenCalledTimes(1);expect(f.callbacks.onResumed).toHaveBeenCalledTimes(1);}finally{f.watch.stop();}
  });
});
