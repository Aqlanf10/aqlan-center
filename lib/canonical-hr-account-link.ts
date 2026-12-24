import "server-only";
import { getPool, insertAuditRow, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { withIsolation } from "./transactions";
import { staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { loadAdministrativeTargetState, loadExclusiveWriterAuthority, type AdministrativeTargetState } from "./staff-authority-proof-internal";
import { hasStaffCapability, validateStaffAccountChange } from "./staff-capabilities";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import { setStaffUserLinkOn } from "./hr";
import { CanonicalHrRefusal } from "./canonical-hr-http";

async function transactionId(client:DbClient) {
 await client.query("SAVEPOINT staff_hr_link_transaction_check");
 await client.query("RELEASE SAVEPOINT staff_hr_link_transaction_check");
 const {rows}=await client.query<{xid:string;isolation:string}>("SELECT pg_current_xact_id()::text AS xid,current_setting('transaction_isolation') AS isolation");
 if(rows.length!==1||rows[0].isolation!=="read committed")throw new Error("STAFF_OPERATION_TRANSACTION_REQUIRED");
 return rows[0].xid;
}

/** Existing unconverted HR legacy-field link only, but always under canonical
 * exclusive authority. B2-converted links are still held by the writer core. */
export async function changeCanonicalHrAccountLinkIn(pool:DbPool,handle:VerifiedDurableSession,input:{staffId:number;userId:number|null;reason:string}) {
 return withIsolation(pool,"READ COMMITTED",async client=>{
  const xid=await transactionId(client);
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[staffLifecycleLockKey("public")]);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('hr-person-identity-v1',0))");
  const actor=await loadExclusiveWriterAuthority(client,handle,"hr.staff.manage","public");
  if(!hasStaffCapability(actor.access,"staff.profile.edit"))throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
  const staff=(await client.query<{user_id:number|null;identity_revision:number}>("SELECT user_id,identity_revision FROM hr_staff WHERE id=$1 FOR UPDATE",[input.staffId])).rows[0];
  if(!staff)throw new CanonicalHrRefusal("staff_not_found",404,"ملف الموظف غير موجود.");
  if(Number(staff.identity_revision??0)>0)throw new CanonicalHrRefusal("staff_link_refused",409,"انتقل الملف إلى روابط الهوية الصريحة؛ استعمل مسار B2.");
  const linked=await client.query<{user_id:number}>("SELECT user_id FROM hr_staff_account_links WHERE staff_id=$1 AND closed_at IS NULL ORDER BY user_id FOR UPDATE",[input.staffId]);
  if(linked.rows.length)throw new CanonicalHrRefusal("staff_link_refused",409,"توجد روابط هوية صريحة؛ استعمل مسار B2 أو تسوية الهوية.");
  const ids=[...new Set([staff.user_id,input.userId,...linked.rows.map(row=>row.user_id)].filter((id):id is number=>id!==null))].sort((a,b)=>a-b);
  if(ids.includes(actor.ownerUserId)||ids.includes(actor.user.id))throw new CanonicalHrRefusal("protected_account",403,"حساب المالك أو حسابك الشخصي محمي من تعديل الروابط هنا.");
  const termination=await client.query(`SELECT 1 FROM hr_service_terminations t JOIN hr_staff h ON h.id=t.staff_id
    WHERE t.reactivated_at IS NULL AND (t.staff_id=$1 OR h.user_id=ANY($2::int[])
      OR EXISTS(SELECT 1 FROM hr_staff_account_links l WHERE l.staff_id=t.staff_id AND l.closed_at IS NULL AND l.user_id=ANY($2::int[]))) LIMIT 1`,[input.staffId,ids]);
  if(termination.rows.length)throw new CanonicalHrRefusal("service_termination_open",409,"لا تغيّر رابط حساب مرتبط بإنهاء خدمة مفتوح؛ استعمل مسار الخدمة المعتمد.");
  const targets:AdministrativeTargetState[]=[];
  for(const id of ids){
   const target=await loadAdministrativeTargetState(client,id,"public","update");
   if(!validateStaffAccountChange(actor.access,{userId:id,ownerUserId:target.ownerUserId,isOwner:target.isOwner,document:target.document},["profile.edit"]).ok)
    throw new CanonicalHrRefusal("outside_target_authority",403,"الحساب خارج نطاق تفويضك.");
   targets.push(target);
  }
  const identity={userId:actor.user.id,username:actor.user.username,role:actor.user.role};
  const result=await setStaffUserLinkOn(client,input.staffId,input.userId,input.reason,identity,hasStaffCapability(actor.access,"hr.payroll.manage"),
    async()=>{await loadExclusiveWriterAuthority(client,handle,"hr.staff.manage","public");});
  if(!result.ok)throw new CanonicalHrRefusal("staff_link_refused",result.status as 400|404|409|503,result.error);
  if(staff.user_id!==input.userId)for(const target of targets){
   const next=target.document.revision+1;
   if(!Number.isSafeInteger(next)||next>2147483647)throw new CanonicalHrRefusal("revision_exhausted",409,"تعذّر تحديث مراجعة حساب مرتبط.");
   const changed=await client.query<{epoch:string}>(`UPDATE users SET permissions=$2 WHERE id=$1 AND authorization_mode='canonical'
      AND authorization_epoch::text=$3 AND (permissions::jsonb->>'revision')::bigint=$4 RETURNING authorization_epoch::text AS epoch`,
      [target.user.id,JSON.stringify({...target.document,revision:next}),target.user.authorizationEpoch,target.document.revision]);
   if(changed.rows.length!==1||BigInt(changed.rows[0].epoch)!==BigInt(target.user.authorizationEpoch)+1n)
    throw new CanonicalHrRefusal("stale-account-revision",409,"تغيّر الحساب المرتبط.");
   await insertAuditRow(client,{action:"staff.account.update",entity:"user",entityId:target.user.id,actor:actor.user.username,actorRole:actor.user.role,
     entityLabel:target.user.username,details:{hrStaffId:input.staffId,hrAccountLinkChanged:true,grantValuesUnchanged:true,sessionsRevoked:true}});
   if((await loadAdministrativeTargetState(client,target.user.id,"public","update")).document.revision!==next)
    throw new CanonicalHrRefusal("stale-account-revision",409,"تعذّر إثبات مراجعة الحساب.");
  }
  await loadExclusiveWriterAuthority(client,handle,"hr.staff.manage","public");
  if(await transactionId(client)!==xid||!revalidateVerifiedDurableSession(handle))throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
  return result.staff;
 });
}

export function changeCanonicalHrAccountLink(handle:VerifiedDurableSession,input:{staffId:number;userId:number|null;reason:string}){
 if(process.env.USE_LOCAL_DB==="true"||usesSharedLocalDatabaseConnection())throw new Error("STAFF_OPERATION_EXCLUSIVE_CONNECTION_REQUIRED");
 return changeCanonicalHrAccountLinkIn(getPool(),handle,input);
}
