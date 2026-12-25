/** Browser-only live session projection watcher. This is never authorization:
 * the server owns every request and changes to the signed tuple require login. */
export const CANONICAL_VERIFY_MS = 12_000;
export const CANONICAL_VERIFY_TIMEOUT_MS = 7_000;
type RecordScope = "none" | "own" | "all";
export interface CanonicalProjection {
  readonly userId: number;
  readonly username: string;
  readonly role: string;
  readonly isOwner: boolean;
  readonly capabilities: readonly string[];
  readonly patientScope: RecordScope;
  readonly appointmentScope: RecordScope;
  readonly clinicianPartyId: number | null;
}
const isScope = (value: unknown): value is RecordScope => value === "none" || value === "own" || value === "all";
export function canonicalProjection(value: unknown): CanonicalProjection | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string,unknown>;
  const id = v.userId ?? v.id;
  const clinician = Object.hasOwn(v,"clinicianPartyId") ? v.clinicianPartyId : v.doctorPartyId;
  if (v.canonical !== true || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0
    || typeof v.username !== "string" || !v.username || typeof v.role !== "string" || !v.role
    || typeof v.isOwner !== "boolean" || !Array.isArray(v.capabilities)
    || !v.capabilities.every(c => typeof c === "string") || !isScope(v.patientScope) || !isScope(v.appointmentScope)
    || !(clinician === null || (typeof clinician === "number" && Number.isSafeInteger(clinician) && clinician > 0))) return null;
  return { userId:id, username:v.username, role:v.role, isOwner:v.isOwner, capabilities:[...new Set(v.capabilities as string[])].sort(),
    patientScope:v.patientScope, appointmentScope:v.appointmentScope, clinicianPartyId:clinician };
}
export function sameCanonicalProjection(a:CanonicalProjection,b:CanonicalProjection):boolean {
  return a.userId === b.userId && a.username === b.username && a.role === b.role && a.isOwner === b.isOwner
    && a.patientScope === b.patientScope && a.appointmentScope === b.appointmentScope
    && a.clinicianPartyId === b.clinicianPartyId && a.capabilities.length === b.capabilities.length
    && a.capabilities.every((c,i)=>c===b.capabilities[i]);
}

export interface CanonicalWatchEnvironment {
  readonly windowEvents: Pick<EventTarget,"addEventListener"|"removeEventListener">;
  readonly documentEvents: Pick<EventTarget,"addEventListener"|"removeEventListener">;
  readonly visible: () => boolean;
  readonly online: () => boolean;
  readonly fetchStatus: (signal: AbortSignal) => Promise<Response>;
  readonly now: () => number;
}
function environment(): CanonicalWatchEnvironment {
  return {windowEvents:window,documentEvents:document,visible:()=>document.visibilityState==="visible",
    online:()=>navigator.onLine!==false,now:Date.now,
    fetchStatus:signal=>fetch("/api/auth/me",{method:"GET",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"},signal})};
}
export function watchCanonicalSession(baseline:CanonicalProjection, callbacks:{
  onUnavailable:()=>void;
  onResumed:()=>void;
  onInvalid:()=>void;
  initiallyPaused?:boolean;
}, env=environment()) {
  let stopped=false, paused=Boolean(callbacks.initiallyPaused), lastSuccess=env.now();
  let active:AbortController|null=null;
  let deadline:ReturnType<typeof setTimeout>|undefined;
  function markUnavailable(){
    if(stopped||paused)return;
    paused=true;
    callbacks.onUnavailable();
  }
  function cancel(){
    if(deadline!==undefined)clearTimeout(deadline);
    deadline=undefined;
    active?.abort(); active=null;
  }
  function invalidate(){
    if(stopped)return;
    stop();
    callbacks.onInvalid();
  }
  async function check(){
    if(stopped||active||!env.visible())return;
    if(!env.online()){markUnavailable();return;}
    // A long-hidden tab must not revive a drawing or other patient information
    // until the first new proof. Routine successful polling does not flicker.
    if(env.now()-lastSuccess>CANONICAL_VERIFY_MS*2)markUnavailable();
    const request=new AbortController();
    active=request;
    const current=()=>!stopped&&active===request&&!request.signal.aborted;
    deadline=setTimeout(()=>{
      if(active!==request)return;
      cancel(); markUnavailable();
    },CANONICAL_VERIFY_TIMEOUT_MS);
    try{
      const response=await env.fetchStatus(request.signal);
      if(!current())return;
      if(response.status===401||response.status===403){invalidate();return;}
      if(!response.ok){markUnavailable();return;}
      const json:unknown=await response.json();
      if(!current())return;
      if(json&&typeof json==="object"&&(json as Record<string,unknown>).canonical!==true){invalidate();return;}
      const proved=canonicalProjection(json);
      if(!proved){markUnavailable();return;}
      // Changed authority (e.g. another tab replaced the cookie) cannot be
      // silently applied to an old mounted patient's content or draft.
      if(!sameCanonicalProjection(baseline,proved)){invalidate();return;}
      lastSuccess=env.now();
      if(paused){paused=false;callbacks.onResumed();}
    }catch{
      if(current())markUnavailable();
    }finally{
      if(active===request){
        if(deadline!==undefined)clearTimeout(deadline);
        deadline=undefined;active=null;
      }
    }
  }
  const trigger=()=>{void check();};
  const offline=()=>{cancel();markUnavailable();};
  const interval=setInterval(trigger,CANONICAL_VERIFY_MS);
  env.windowEvents.addEventListener("focus",trigger);
  env.windowEvents.addEventListener("online",trigger);
  env.windowEvents.addEventListener("offline",offline);
  env.documentEvents.addEventListener("visibilitychange",trigger);
  function stop(){
    if(stopped)return;
    stopped=true;
    cancel();clearInterval(interval);
    env.windowEvents.removeEventListener("focus",trigger);
    env.windowEvents.removeEventListener("online",trigger);
    env.windowEvents.removeEventListener("offline",offline);
    env.documentEvents.removeEventListener("visibilitychange",trigger);
  }
  if(!env.online())offline();
  else if(paused)trigger();
  return {check:trigger,holdAndCheck:()=>{markUnavailable();trigger();},stop};
}
