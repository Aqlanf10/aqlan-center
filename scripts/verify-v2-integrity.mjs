import './load-env.mjs';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { pgConnection } from '../lib/pgConnection.ts';
import { planAgreementRevision, portalPlanView } from '../lib/portalPlan.ts';
const source=process.env.DATABASE_URL;
if(!source)throw Error('DATABASE_URL required');
const name=`v2_integrity_${Date.now()}_${process.pid}`;
const url=new URL(source);url.pathname=`/${name}`;
const admin=new Client(pgConnection(source));await admin.connect();await admin.query(`CREATE DATABASE ${name}`);
process.env.DATABASE_URL=url.toString();const db=await import('../lib/db.ts');
const today='2026-08-30';let passed=0;const failures=[];
const check=(label,ok)=>{if(ok){passed++;console.log(`PASS ${label}`);}else{failures.push(label);console.error(`FAIL ${label}`);}};
try {
  await db.ensureSchema();
  const patient=await db.createPatient({fullName:'Synthetic V2 integrity',phone:null,altPhone:null,gender:'male',birthYear:null,address:null,medicalAlert:null,note:null});
  const other=await db.createPatient({fullName:'Other synthetic patient',phone:null,altPhone:null,gender:'male',birthYear:null,address:null,medicalAlert:null,note:null});
  const add=(planId,toothCode=16,amount=100)=>db.addPlanItem({planId,serviceId:null,serviceName:'Synthetic restoration',category:'filling',toothCode,surfaces:'O',quantity:1,unitPriceMinor:amount,note:null});
  const create=async(title)=>{const id=await db.createPlan({patientId:patient.id,title,totalMinor:0,baseCurrency:'YER',startDate:today,note:null,createdBy:'test',installments:[]});assert.ok((await add(id)).ok);return id;};
  const get=(id)=>db.getPlan(id,today);
  const decide=(id,decision,revision)=>db.recordPortalPlanDecision({planId:id,patientId:patient.id,decision,note:'Synthetic decision',expectedRevision:revision});
  const stale=await create('Stale displayed terms');
  const displayed=await get(stale);const oldRevision=planAgreementRevision(displayed);
  await add(stale,26,200);
  const staleResult=await decide(stale,'accepted',oldRevision);
  check('changed displayed items cannot be accepted',!staleResult.ok&&!(await get(stale)).consentAt);
  const currentRevision=planAgreementRevision(await get(stale));
  check('cross-patient decision remains forbidden',!(await db.recordPortalPlanDecision({planId:stale,patientId:other.id,decision:'accepted',note:null,expectedRevision:currentRevision})).ok);
  check('missing displayed revision is rejected',!(await decide(stale,'accepted',undefined)).ok);
  const current=await decide(stale,'accepted',currentRevision);
  check('reviewed current terms can be accepted',current.ok&&(await get(stale)).totalMinor===300);
  check('accepted plan blocks later decline',!(await decide(stale,'declined',planAgreementRevision(await get(stale)))).ok);
  for(let i=0;i<8;i++) {
    const id=await create(`Concurrent portal decision ${i}`);const revision=planAgreementRevision(await get(id));
    const results=await Promise.all([decide(id,'accepted',revision),decide(id,'declined',revision)]);
    const final=await get(id);
    check(`accept/decline race ${i+1} has exactly one atomic outcome`,results.filter(r=>r.ok).length===1&&Boolean(final.consentAt)===(final.portalDecision==='accepted'));
  }
  const refused=await create('Portal refusal is not overridden');
  assert.ok((await decide(refused,'declined',planAgreementRevision(await get(refused)))).ok);
  const staffOverride=await db.recordPlanConsent({planId:refused,actor:'staff',note:'Synthetic attempted override'});
  check('staff consent cannot contradict an earlier portal refusal',!staffOverride.ok&&!(await get(refused)).consentAt&&(await get(refused)).portalDecision==='declined');
  for(let i=0;i<4;i++) {
    const id=await create(`Concurrent staff/portal decision ${i}`);const revision=planAgreementRevision(await get(id));
    const results=await Promise.all([db.recordPlanConsent({planId:id,actor:'staff',note:null}),decide(id,'declined',revision)]);
    const final=await get(id);
    check(`staff consent/decline race ${i+1} cannot contradict patient decision`,results.filter(r=>r.ok).length===1&&!(final.consentAt&&final.portalDecision==='declined'));
  }
  const versioned=await create('Versioned chart');
  await db.recordPlanConsent({planId:versioned,actor:'test',note:null,schedule:{count:2,everyDays:30,firstDueDate:today}});
  const original=await get(versioned);
  const version=await db.clonePlanVersion({planId:versioned,actor:'test'});assert.ok(version.ok);
  const replacement=await get(version.id);
  const terms=p=>p.installments.map(({number,dueDate,amountMinor})=>({number,dueDate,amountMinor}));
  check('version keeps every agreed installment amount and due date',replacement.installments.length===2&&JSON.stringify(terms(original))===JSON.stringify(terms(replacement)));
  const oldRecords=(await db.patientChart(patient.id)).records.filter(r=>r.sourcePlanId===versioned);
  check('cancelled plan keeps historical source linkage',oldRecords.length===1&&oldRecords[0].inactivePlan);
  const beforeChart=await db.patientChart(patient.id);
  check('cancelled plan is absent from active chart',!beforeChart.chart.flatMap(([,tooth])=>tooth.planned).some(r=>r.sourcePlanId===versioned));
  assert.ok((await decide(version.id,'accepted',planAgreementRevision(replacement))).ok);
  const afterChart=await db.patientChart(patient.id);
  check('replacement creates exactly one active planned entry',afterChart.chart.flatMap(([,tooth])=>tooth.planned).filter(r=>r.sourcePlanId===version.id).length===1);
  const view=portalPlanView(await get(version.id));
  check('portal displays every installment term',JSON.stringify(view.installments)===JSON.stringify(terms(original)));
  check('scheduled replacement cannot silently change billing terms',!(await add(version.id,36,200)).ok);
  const legacy=await create('Legacy generated chart entry');
  await db.recordPlanConsent({planId:legacy,actor:'test',note:null});
  // Synthetic old-schema record: remove only provenance fields to test additive migration.
  await db.getPool().query('UPDATE tooth_conditions SET source_plan_id=NULL,source_plan_item_id=NULL WHERE source_plan_id=$1',[legacy]);
  await db.setPlanStatus(legacy,'cancelled');db.schemaReadyReset();await db.ensureSchema();
  const migrated=(await db.patientChart(patient.id)).records.filter(r=>r.sourcePlanId===legacy);
  check('legacy consent chart provenance is annotated without deleting history',migrated.length===1&&migrated[0].inactivePlan);
  const {rows:[staff]}=await db.getPool().query("INSERT INTO users(username,display_name,role,password_hash) VALUES('v2synthetic','Synthetic staff','admin','unused-test-only') RETURNING id");
  const task=await db.createStaffTask({title:'Old task',details:null,priority:'low',assignedTo:staff.id,patientId:null,dueDate:null,createdBy:staff.id});
  await db.getPool().query("INSERT INTO staff_tasks(title,priority,created_by) SELECT 'New task '||n,'urgent',$1 FROM generate_series(1,501)n",[staff.id]);
  assert.ok(!(await db.listStaffTasks()).some(t=>t.id===task.id));
  check('task lookup finds an authorized older task beyond list limit',typeof db.getStaffTask==='function'&&(await db.getStaffTask(task.id))?.id===task.id);
  console.log(`${passed} V2 integrity checks passed; ${failures.length} failed.`);
  assert.deepEqual(failures,[]);
} finally {
  await db.getPool().end();await admin.query(`DROP DATABASE ${name}`);await admin.end();
}
