import { readFileSync } from 'node:fs';
import { createHash, randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { staffIdentitySubstrateSql } from './staff-identity-substrate-schema.mjs';
import { initializeStaffIdentitySubstrate, bindStaffAccountIncarnation } from './staff-identity-substrate.mjs';
import { staffRuntimeSchemaSql } from './staff-runtime-schema.mjs';
import { inspectStaffRuntimeSchema } from './staff-runtime-probe.mjs';
import { readStaffEntryMode, staffLifecycleLockKey } from './legacy-staff-schema.mjs';
const scrypt=promisify(scryptCb);
const refusal=(reason)=>{ throw new Error('SYNTHETIC_FIXTURE_'+reason); };
const doc=JSON.stringify({schemaVersion:2,confirmation:'owner',revision:1,patientScope:'none',appointmentScope:'none',grants:{}});
const syntheticMarker='synthetic-claude-rehearsal-not-real-owner';
export function validateRailwayTarget(env) {
  if(env.RAILWAY_PROJECT_ID!=='b10feae8-07db-461b-b898-1f73c2714d57' ||
      env.RAILWAY_ENVIRONMENT_ID!=='2bf9b6b2-7837-42cf-bd35-6cecf9bac397' ||
      env.RAILWAY_SERVICE_ID!=='d1f2eeb3-c171-431d-ba79-71eed80ce871' ||
      env.DATABASE_ENVIRONMENT!=='staging') refusal('TARGET');
  const u=new URL(env.DATABASE_URL);
  if(!['postgres:','postgresql:'].includes(u.protocol) ||
     u.hostname!=='postgres-8e0p.railway.internal' || (u.port||'5432')!=='5432' ||
     u.pathname!=='/aqlan_center_mini_v2' || !u.username || !u.password || u.search || u.hash) refusal('DATABASE_URL');
  if(typeof env.SYNTHETIC_RECEPTION_PASSWORD!=='string' || env.SYNTHETIC_RECEPTION_PASSWORD.length<20) refusal('DEMO_CREDENTIAL');
  return u;
}
// No public endpoint. Only an entirely synthetic empty database; the same frozen
// schema and fixture transitions as the original built-app canonical-entry journey.
// No claim of actual clinic-owner provenance, no trigger disabling, no real grants.
export async function installSyntheticFixture(c,password) {
  await c.query('BEGIN');
  try {
    await c.query("SET LOCAL lock_timeout='8s'; SET LOCAL statement_timeout='45s'; SET LOCAL search_path TO public, pg_catalog");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[staffLifecycleLockKey('public')]);
    await c.query("LOCK TABLE public.users,public.parties,public.patients IN ACCESS EXCLUSIVE MODE");
    if(await readStaffEntryMode(c,'public')!=='legacy') {
      await inspectStaffRuntimeSchema(c,'public');
      const {rows}=await c.query("SELECT c.state,h.status,c.recovery_reference,u.username FROM public.staff_authority_control c CROSS JOIN public.staff_identity_state h JOIN public.users u ON u.id=c.owner_user_id WHERE c.singleton AND h.singleton");
      if(rows.length!==1 || rows[0].state!=='active' || rows[0].status!=='ready' || rows[0].username!=='claude_trial' || rows[0].recovery_reference!==syntheticMarker) refusal('NOT_OUR_FIXTURE');
      await c.query('ROLLBACK'); return {alreadyReady:true,synthetic:true};
    }
    const {rows}=await c.query("SELECT id,username,display_name,role,is_active,party_id FROM public.users ORDER BY id");
    if(rows.length!==1 || rows[0].username!=='claude_trial' || rows[0].display_name!=='مدير البروفة التجريبية' || rows[0].role!=='admin' || rows[0].is_active!==true || rows[0].party_id!==null) refusal('UNEXPECTED_ACCOUNTS');
    const owner=rows[0].id;
    // Do not touch business data. No rows in any patient-related, financial,
    // visit, booking, or employee record table (configuration/catalogs excluded).
    const {rows:tables}=await c.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND (tablename ~ '^(patient|appointment|visit|invoice|payment|receipt|lab_order|hr_staff|document|ceph|ortho_case)' OR tablename IN ('parties','staff')) ORDER BY tablename");
    const ignored=new Set(['patient_numbering','patient_number_series','patient_numbering_settings','appointment_services','appointment_statuses','invoice_sequences','invoice_number_sequences']);
    for(const {tablename} of tables) {
      if(ignored.has(tablename)) continue;
      if(!/^[a-z_][a-z_0-9]*$/.test(tablename)) refusal('IDENTIFIER');
      await c.query('LOCK TABLE public."'+tablename+'" IN SHARE ROW EXCLUSIVE MODE');
      const {rows:[r]}=await c.query('SELECT EXISTS(SELECT 1 FROM public."'+tablename+'" LIMIT 1) AS occupied');
      if(r.occupied) refusal('NONEMPTY_'+tablename);
    }
    await c.query("UPDATE public.users SET display_name='مالك البروفة (اصطناعي)',permissions=$1 WHERE id=$2",[doc,owner]);
    const salt=randomBytes(16).toString('hex');
    const hash='scrypt:'+salt+':'+(await scrypt(password,salt,64)).toString('hex');
    const {rows:[reception]}=await c.query("INSERT INTO public.users(username,display_name,password_hash,role,is_active,permissions) VALUES('claude_reception_demo','استقبال تجريبي (اصطناعي)',$1,'reception',TRUE,$2) RETURNING id",[hash,doc]);
    const frozen=readFileSync(new URL('./frozen-0076.sql',import.meta.url),'utf8');
    await c.query(frozen);
    await c.query(staffIdentitySubstrateSql('public'));
    let h=await initializeStaffIdentitySubstrate(c,'public');
    for(const userId of [owner,reception.id].sort((a,b)=>a-b)) {
      h=await bindStaffAccountIncarnation(c,{userId,currentSubjectId:null,expected:{generationId:h.generationId,registryRevision:h.registryRevision}},'public');
    }
    await c.query(staffRuntimeSchemaSql('public'));
    const digest=createHash('sha256').update(JSON.stringify({synthetic:true,owner,reception:reception.id,generationId:h.generationId,registryRevision:h.registryRevision,documents:doc})).digest('hex');
    await c.query("UPDATE public.users SET authorization_mode='canonical'");
    await c.query("UPDATE public.staff_authority_control SET state='prepared',pending_owner_user_id=$1,conversion_digest=$2,recovery_reference=$3 WHERE singleton",[owner,digest,syntheticMarker]);
    await c.query("UPDATE public.staff_authority_control SET state='active',owner_user_id=$1,pending_owner_user_id=NULL WHERE singleton",[owner]);
    await c.query("UPDATE public.staff_identity_state SET status='ready',ready_owner_subject_id=(SELECT subject_id FROM public.staff_identity_current WHERE user_id=$1),ready_control_epoch=(SELECT binding_epoch FROM public.staff_authority_control) WHERE singleton",[owner]);
    await inspectStaffRuntimeSchema(c,'public');
    await c.query("INSERT INTO public.audit_log(action,entity,entity_id,summary,details,actor,actor_role) VALUES('synthetic.rehearsal.fixture','user',$1,'Synthetic Claude preview, not real owner provenance',$2::jsonb,'synthetic-fixture','admin')",[String(owner),JSON.stringify({synthetic:true,planDigest:digest,originalSource:'e01d667f5291cc5f541435edc70e166df8cab7af'})]);
    await c.query('COMMIT');
    return {synthetic:true,ready:true,accounts:2};
  } catch(e) { await c.query('ROLLBACK').catch(()=>{}); throw e; }
}
