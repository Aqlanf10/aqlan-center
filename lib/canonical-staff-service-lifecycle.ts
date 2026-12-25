import "server-only";
import { getPool, insertAuditRow, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { withIsolation } from "./transactions";
import { staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { loadAdministrativeTargetState, loadExclusiveWriterAuthority, type AdministrativeTargetState } from "./staff-authority-proof-internal";
import { hasStaffCapability, validateStaffAccountChange } from "./staff-capabilities";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import { reactivateStaffServiceOn, StaffLifecycleError, terminateStaffServiceOn } from "./staff-lifecycle";

async function transactionId(client: DbClient) {
 await client.query("SAVEPOINT staff_service_lifecycle_transaction_check");
 await client.query("RELEASE SAVEPOINT staff_service_lifecycle_transaction_check");
 const { rows } = await client.query<{ xid:string; isolation:string }>("SELECT pg_current_xact_id()::text AS xid,current_setting('transaction_isolation') AS isolation");
 if (rows.length !== 1 || rows[0].isolation !== "read committed") throw new Error("STAFF_OPERATION_TRANSACTION_REQUIRED");
 return rows[0].xid;
}

interface Input {
 readonly staffId:number;
 readonly action:"terminate"|"reactivate";
 readonly reason:unknown;
 readonly effectiveAt?:unknown;
 readonly effectiveDate?:unknown;
 readonly immediate?:boolean;
}

/** Canonical HR service lifecycle; same authority fence as account/identity
 * writers, no role inference, no separate authorization transaction. Existing
 * physical HR records and financial history are preserved by legacy writer core. */
export async function changeCanonicalStaffServiceLifecycleIn(pool:DbPool, session:VerifiedDurableSession, input:Input) {
 if (!Number.isSafeInteger(input.staffId) || input.staffId <= 0) throw new StaffLifecycleError("invalid_staff_id",400,"معرّف الموظف غير صالح.");
 if (input.action !== "terminate" && input.action !== "reactivate") throw new StaffLifecycleError("invalid_action",400,"الإجراء غير مدعوم.");
 return withIsolation(pool,"READ COMMITTED",async client => {
  const xid = await transactionId(client);
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[staffLifecycleLockKey("public")]);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('hr-person-identity-v1',0))");
  const actor = await loadExclusiveWriterAuthority(client,session,"hr.staff.manage","public");
  if (!hasStaffCapability(actor.access,"staff.accounts.disable")) throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
  const staff = (await client.query<{ id:number; user_id:number|null }>("SELECT id,user_id FROM hr_staff WHERE id=$1 FOR UPDATE",[input.staffId])).rows[0];
  if (!staff) throw new StaffLifecycleError("staff_not_found",404,"ملف الموظف غير موجود.");
  const linked = await client.query<{ user_id:number }>(
   "SELECT user_id FROM hr_staff_account_links WHERE staff_id=$1 AND closed_at IS NULL ORDER BY user_id FOR UPDATE",[staff.id]);
  const userIds = Array.from(new Set([...(staff.user_id === null ? [] : [staff.user_id]), ...linked.rows.map(row=>row.user_id)])).sort((a,b)=>a-b);
  const targets:AdministrativeTargetState[]=[];
  for (const userId of userIds) {
   const target=await loadAdministrativeTargetState(client,userId,"public","update");
   const decision=validateStaffAccountChange(actor.access,{userId,ownerUserId:target.ownerUserId,isOwner:target.isOwner,document:target.document},["accounts.disable"]);
   if (!decision.ok) throw new StaffLifecycleError(target.isOwner?"owner_account_protected":userId===actor.user.id?"self_suspension_forbidden":"forbidden",403,"لا تملك صلاحية إنهاء أو تفعيل خدمة الحساب المرتبط.");
   targets.push(target);
  }
  const prior = (await client.query<{ due:boolean }>(
   "SELECT effective_at<=clock_timestamp() AS due FROM hr_service_terminations WHERE staff_id=$1 AND reactivated_at IS NULL FOR UPDATE",[staff.id])).rows[0];
  const context={staffId:staff.id,reason:input.reason,actor:{userId:actor.user.id,username:actor.user.username,role:actor.user.role}};
  let outcome:{ok:true;termination?:Awaited<ReturnType<typeof terminateStaffServiceOn>>;reactivated?:true;staffId?:number};
  let rotate=false;
  if(input.action==="reactivate"){
   outcome={ok:true,...await reactivateStaffServiceOn(client,context)};
   // Cancellation before a scheduled termination ever takes effect is not
   // a credential revocation; already-effective or historical termination is.
   rotate=prior?.due!==false;
  }else{
   const termination=await terminateStaffServiceOn(client,{...context,effectiveAt:input.effectiveAt,effectiveDate:input.effectiveDate,immediate:input.immediate});
   outcome={ok:true,termination};
   // Future termination alone does not invalidate the currently valid session.
   // An earlier already-effective termination must never revive on reschedule.
   rotate=termination.isEffectiveNow || prior?.due===true;
  }
  if(rotate) for(const target of targets){
   const next=target.document.revision+1;
   if(!Number.isSafeInteger(next)||next>2147483647)throw new StaffLifecycleError("permission_revision_exhausted",409,"تعذّر تحديث مراجعة الحساب بأمان.");
   const result=await client.query<{epoch:string}>(`UPDATE users SET permissions=$2
       WHERE id=$1 AND authorization_mode='canonical' AND authorization_epoch::text=$3
       AND (permissions::jsonb->>'revision')::bigint=$4 RETURNING authorization_epoch::text AS epoch`,
       [target.user.id,JSON.stringify({...target.document,revision:next}),target.user.authorizationEpoch,target.document.revision]);
   if(result.rows.length!==1||BigInt(result.rows[0].epoch)!==BigInt(target.user.authorizationEpoch)+1n)
    throw new StaffLifecycleError("stale_account_revision",409,"تغيّر الحساب؛ أعد تحميل بياناته.");
   await insertAuditRow(client,{action:"staff.account.update",entity:"user",entityId:target.user.id,
     actor:actor.user.username,actorRole:actor.user.role,entityLabel:target.user.username,
     details:{serviceLifecycle:input.action,staffId:staff.id,grantValuesUnchanged:true,sessionsRevoked:true}});
   const final=await loadAdministrativeTargetState(client,target.user.id,"public","update");
   if(final.document.revision!==next)throw new StaffLifecycleError("stale_account_revision",409,"تعذّر إثبات مراجعة الحساب.");
  }
  await loadExclusiveWriterAuthority(client,session,"hr.staff.manage","public");
  if(await transactionId(client)!==xid||!revalidateVerifiedDurableSession(session))throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
  return outcome;
 });
}
export function changeCanonicalStaffServiceLifecycle(session:VerifiedDurableSession,input:Input) {
 if(process.env.USE_LOCAL_DB==="true"||usesSharedLocalDatabaseConnection())throw new Error("STAFF_OPERATION_EXCLUSIVE_CONNECTION_REQUIRED");
 return changeCanonicalStaffServiceLifecycleIn(getPool(),session,input);
}
