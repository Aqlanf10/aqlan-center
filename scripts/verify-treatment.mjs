import './load-env.mjs';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { pgConnection } from '../lib/pgConnection.ts';
import { patientBalance } from '../lib/money.ts';
import { hashPassword } from '../lib/auth.ts';
import { planAgreementRevision } from '../lib/portalPlan.ts';
const source=process.env.DATABASE_URL;if(!source)throw Error('DATABASE_URL required');
const name=`treatment_check_${Date.now()}`;const url=new URL(source);url.pathname=`/${name}`;
const admin=new Client(pgConnection(source));await admin.connect();await admin.query(`CREATE DATABASE ${name}`);
process.env.DATABASE_URL=url.toString();const db=await import('../lib/db.ts');const workflow=await import('../lib/treatmentWorkflow.ts');
let checks=0;const check=(label,ok)=>{assert.ok(ok,label);checks++;console.log(`✓ ${label}`);};
const today='2026-08-30';
const ledgerFor=async id=>{const l=await db.patientLedger(id);return {...l,balance:patientBalance(l.invoices,db.asPaymentLikes(l.payments),l.opening?.amountMinor??0)};};
try {
  await db.ensureSchema();
  await db.createFirstAdmin({username:'admin',displayName:'مدير الاختبار',passwordHash:await hashPassword('test-admin-password-2026')});
  check('complete categorized catalog imported',(await workflow.importClinicCatalog()).added>=80);
  check('reimport is idempotent',(await workflow.importClinicCatalog()).added===0);
  const list=await db.listServices();const byCode=code=>list.find(s=>s.catalogCode===code);
  const patient=await db.createPatient({fullName:'مريض اختبار عصب ووتد وبناء',phone:null,altPhone:null,gender:'male',birthYear:null,address:null,medicalAlert:null,note:null});
  const newPlan=(title,items)=>workflow.createClinicalPlan({patientId:patient.id,title,baseCurrency:'YER',startDate:today,createdBy:'test',items});
  const planItem=code=>({serviceId:byCode(code).id,toothCode:16,quantity:1});
  await assert.rejects(()=>newPlan('بلا أسعار',[planItem('rct')]));
  check('unpriced service rejected with no orphan plan',!(await db.listPatientPlans(patient.id,today)).length);
  await workflow.setCatalogPrices([{id:byCode('rct').id,priceMinor:30000},{id:byCode('post').id,priceMinor:10000},{id:byCode('core').id,priceMinor:15000}]);
  await workflow.importClinicCatalog();check('reimport preserves clinic prices',(await db.getService(byCode('rct').id)).priceMinor===30000);
  const created=await newPlan('عصب + وتد + بناء',['rct','post','core'].map(planItem));
  check('three lines saved atomically with total',created.totalMinor===55000&&(await db.getPlan(created.id,today)).items.length===3);
  await db.recordPlanConsent({planId:created.id,actor:'test',note:'موافقة اختبارية'});
  await db.updateService(byCode('rct').id,{priceMinor:40000});
  const plan=await db.getPlan(created.id,today);
  const createVisit=()=>db.addVisit({patientId:patient.id,patientName:patient.fullName,patientPhone:null,note:null});
  const line=item=>({planItemId:item.id,serviceId:item.serviceId,toothCode:item.toothCode,quantity:item.quantity,unitPriceMinor:item.unitPriceMinor,surfaces:null,doctorId:null,note:null});
  const notes={chiefComplaint:'ألم',examination:null,diagnosis:'توثيق اختبار',treatmentDone:'إجراء اختبار',nextPlan:'استكمال',doctorId:null};
  const sign=v=>db.signClinicalVisit({visitId:v.id,baseCurrency:'YER',signedBy:'test'});
  const first=await createVisit();await db.setVisitProcedures({visitId:first.id,procedures:[line(plan.items[0])],notes});
  const signed=await sign(first);
  check('first visit bills agreed price despite catalog change',(await db.getInvoice(signed.invoiceId)).totalMinor===30000);
  check('completion linked to visit',(await db.getPlan(plan.id,today)).items[0].visitId===first.id);
  check('repeated signature creates no invoice',(await sign(first)).reason==='already_signed');
  await db.openShift({openedBy:'test',opening:{YER:0,SAR:0,USD:0}});
  await db.recordPayment({patientId:patient.id,invoiceId:signed.invoiceId,kind:'payment',amountMinor:10000,currency:'YER',baseCurrency:'YER',exchangeRate:1,method:'cash',note:null,createdBy:'test'});
  let ledger=await ledgerFor(patient.id);
  check('partial payment leaves correct debt',ledger.balance.billedMinor===30000&&ledger.balance.collectedMinor===10000&&ledger.balance.dueMinor===20000);
  const followup=await createVisit();await db.setVisitProcedures({visitId:followup.id,procedures:[],notes:{...notes,treatmentDone:'جلسة متابعة ضمن العلاج'}});
  check('follow-up note creates no repeated charge',(await sign(followup)).invoiceId===null);
  const second=await createVisit();await db.setVisitProcedures({visitId:second.id,procedures:plan.items.slice(1).map(line),notes});
  const result=await sign(second);
  check('post and core share second invoice',(await db.getInvoice(result.invoiceId)).items.length===2);
  ledger=await ledgerFor(patient.id);
  check('course reconciles with ledger',ledger.invoices.length===2&&ledger.balance.billedMinor===55000&&ledger.balance.dueMinor===45000);
  check('all work marked completed',(await db.getPlan(plan.id,today)).itemsProgress.doneCount===3);
  const shift=await db.getOpenShift();const payments=await db.listShiftPayments(shift.id);
  check('cashier records cash received only',payments.length===1&&payments[0].amountMinor===10000);
  const other=await createVisit();await assert.rejects(()=>db.setVisitProcedures({visitId:other.id,procedures:[line(plan.items[0])],notes}));
  check('completed item cannot be billed again',(await db.getClinicalVisit(other.id)).procedures.length===0);
  await assert.rejects(()=>db.setVisitProcedures({visitId:other.id,procedures:[{...line(plan.items[1]),planItemId:null,unitPriceMinor:-1}],notes:{...notes,diagnosis:'لا تحفظني'}}));
  check('invalid draft rolls back notes',(await db.getClinicalVisit(other.id)).diagnosis===null);
  const installment=await newPlan('خطة بأقساط',[{...planItem('core'),toothCode:26}]);
  await db.recordPlanConsent({planId:installment.id,actor:'test',note:null});
  check('installment schedule created',(await db.schedulePlanInstallments({planId:installment.id,count:3,firstDueDate:today,everyDays:30})).ok);
  const installmentPlan=await db.getPlan(installment.id,today);
  const visits=await Promise.all([createVisit(),createVisit()]);
  for(const v of visits)await db.setVisitProcedures({visitId:v.id,procedures:[line(installmentPlan.items[0])],notes});
  const results=await Promise.allSettled(visits.map(sign));
  check('concurrent visits cannot complete same item',results.filter(r=>r.status==='fulfilled'&&!r.value.reason).length===1);
  check('installment-covered work generates no duplicate invoice',results.some(r=>r.status==='fulfilled'&&r.value.invoiceId===null));
  check('account unchanged before installment payment',(await ledgerFor(patient.id)).balance.billedMinor===55000);
  await db.recordPlanInstallment({planId:installment.id,patientId:patient.id,installmentNumber:1,planTitle:installmentPlan.title,amountMinor:5000,currency:'YER',baseCurrency:'YER',exchangeRate:1,method:'cash',note:null,createdBy:'test'});
  ledger=await ledgerFor(patient.id);
  check('installment reconciles with cash and patient',ledger.balance.billedMinor===60000&&ledger.balance.collectedMinor===15000&&ledger.balance.dueMinor===45000);

  check('billed plan cannot switch to installment billing',!(await db.schedulePlanInstallments({planId:plan.id,count:3,firstDueDate:today,everyDays:30})).ok);
  const payInput={planId:installment.id,patientId:patient.id,installmentNumber:1,planTitle:'untrusted title',amountMinor:8000,currency:'YER',baseCurrency:'YER',exchangeRate:1,method:'cash',note:null,createdBy:'test'};
  const competing=await Promise.all([db.recordPlanInstallment(payInput),db.recordPlanInstallment(payInput)]);
  check('concurrent installments cannot exceed agreed balance',competing.filter(p=>'paymentId' in p).length===1&&competing.some(p=>p.reason==='exceeds_balance'));
  const atom=await newPlan('موافقة وأقساط ذرية',[{...planItem('post'),toothCode:36}]);
  const invalidConsent=await db.recordPlanConsent({planId:atom.id,actor:'test',note:null,schedule:{count:100,everyDays:30,firstDueDate:today}});
  check('invalid installment schedule does not record consent',!invalidConsent.ok&&!(await db.getPlan(atom.id,today)).consentAt);
  const validConsent=await db.recordPlanConsent({planId:atom.id,actor:'test',note:null,schedule:{count:2,everyDays:30,firstDueDate:today}});
  check('consent and schedule saved together',validConsent.ok&&(await db.getPlan(atom.id,today)).installments.length===2);

  // اتفاقٌ مالي بلا plan_items — كحالة التقويم بمبلغ ثابت مقسّط — يجب أن يقبل
  // موافقة المريض من البوابة من دون أن يُعامَل كخطة سريرية فارغة.
  const financialPlanId=await db.createPlan({
    patientId:patient.id,title:'تقويم بمبلغ متفق عليه',totalMinor:12000,baseCurrency:'YER',
    startDate:today,note:null,createdBy:'test',
    installments:[
      {number:1,dueDate:today,amountMinor:6000},
      {number:2,dueDate:'2026-09-29',amountMinor:6000},
    ],
  });
  check('financial agreement created without clinical items',Boolean(financialPlanId));
  const portalAccepted=await db.recordPortalPlanDecision({
    planId:financialPlanId,patientId:patient.id,decision:'accepted',note:'توقيع مريض اختبار',
    expectedRevision:planAgreementRevision(await db.getPlan(financialPlanId,today)),
  });
  const acceptedFinancial=await db.getPlan(financialPlanId,today);
  check('portal accepts installment agreement without plan items',
    portalAccepted.ok&&Boolean(acceptedFinancial.consentAt)&&acceptedFinancial.portalDecision==='accepted'&&acceptedFinancial.installments.length===2);
  const financialVersion=await db.clonePlanVersion({planId:financialPlanId,actor:'test'});
  check('financial installment agreement cannot silently lose terms through clinical versioning',!financialVersion.ok);

  // الخطة السريرية المقفلة قبل التنفيذ أو التحصيل يمكن إصدار نسخة جديدة منها،
  // فيُحفظ القديم كسجل اتفاق ويعود الجديد مسودةً ببنوده نفسها.
  const clinicalVersion=await db.clonePlanVersion({planId:atom.id,actor:'test'});
  check('locked clinical plan can create a clean new version before work or payment',clinicalVersion.ok);
  if(clinicalVersion.ok){
    const oldAtom=await db.getPlan(atom.id,today);
    const newAtom=await db.getPlan(clinicalVersion.id,today);
    check('clinical version preserves old agreement and reopens consent on new copy',
      oldAtom.status==='cancelled'&&newAtom.status==='active'&&!newAtom.consentAt&&newAtom.versionNumber===2&&newAtom.items.length===oldAtom.items.length);
    assert.deepEqual(newAtom.installments.map(({number,dueDate,amountMinor})=>({number,dueDate,amountMinor})),oldAtom.installments.map(({number,dueDate,amountMinor})=>({number,dueDate,amountMinor})));
    check('clinical version preserves the exact installment agreement',newAtom.installments.length===2);
  }

  const history=await db.createPatient({fullName:'Long history',phone:null,altPhone:null,gender:'male',birthYear:null,address:null,medicalAlert:null,note:null});
  await db.getPool().query(`INSERT INTO invoices(invoice_number,patient_id,total_minor,base_currency,created_by) SELECT 'HIST-I-'||n,$1,10,'YER','test' FROM generate_series(1,110) n`,[history.id]);
  await db.getPool().query(`INSERT INTO payments(receipt_number,patient_id,shift_id,kind,amount_minor,currency,exchange_rate,base_amount_minor,base_currency,method,created_by) SELECT 'HIST-R-'||n,$1,$2,'payment',1,'YER',1,1,'YER','cash','test' FROM generate_series(1,201) n`,[history.id,shift.id]);
  const historical=await ledgerFor(history.id);
  check('ledger includes history beyond old 100/200 row limits',historical.invoices.length===110&&historical.payments.length===201&&historical.balance.dueMinor===899);
  console.log(`${checks} treatment checks passed.`);
  if(process.env.KEEP_TEST_DB==='1')console.log(`TEST_DATABASE=${url}; PATIENT_ID=${patient.id}; VISIT_ID=${other.id}`);
} finally {
  // Normal DROP waits for closing pool connections without killing them.
  await db.getPool().end();if(process.env.KEEP_TEST_DB!=='1')await admin.query(`DROP DATABASE ${name}`);await admin.end();
}
