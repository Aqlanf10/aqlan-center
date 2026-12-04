import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

export async function exerciseLabInvoice(pool: Pool, base: string, admin: string, employee: string) {
  const api = async (path: string, method: string, cookie: string, expected: number, data?: unknown, key?: string) => {
    const response = await fetch(base+path,{method,redirect:"manual",
      headers:{"Content-Type":"application/json",Origin:base,cookie,...(key?{"Idempotency-Key":key}:{})},
      body:data===undefined?undefined:JSON.stringify(data)});
    const body=await response.json();
    assert.equal(response.status,expected,method+" "+path+" "+(body.code??body.message??""));
    return body;
  };
  // Only prerequisites are seeded. All clinical, billing and collection commands go through the running image.
  const doctor=(await pool.query("INSERT INTO parties(name,kind) VALUES('Synthetic image dentist','doctor') RETURNING id")).rows[0].id;
  const service=(await pool.query("INSERT INTO services(name,category,price_minor,is_active,price_configured) VALUES('Synthetic image crown','crown',1000,true,true) RETURNING id")).rows[0].id;
  const patient=(await pool.query("INSERT INTO patients(patient_number,full_name) VALUES(aqlan_allocate_patient_number(),'Synthetic image case') RETURNING id")).rows[0].id;
  await api("/api/shifts","POST",admin,201,{opening:{YER:"0",SAR:"0",USD:"0"}});
  const work={intentId:randomUUID(),memberId:randomUUID(),expectedRevision:0,groupKind:"single",
    prescription:{partyId:null,shade:"",stumpShade:"",toothNumbers:"",dueDate:"2027-01-10",impressionType:"physical",priority:"normal"}};
  const invoiceBody={patientId:patient,currency:"YER",idempotencyKey:"image-invoice-"+randomUUID(),
    items:[{serviceId:service,doctorId:doctor,quantity:1,sessions:1,price:"1000",toothCode:27,episodeTeeth:[27],labWork:work}]};
  await api("/api/invoices","POST",employee,403,invoiceBody);
  const invoice=await api("/api/invoices","POST",admin,201,invoiceBody);
  assert.equal(invoice.totalMinor,1000);
  assert.equal(invoice.labWork.length,1);
  const receipt=invoice.labWork[0], line=invoice.items[0];
  assert.equal(receipt.intentId,work.intentId);
  assert.ok(receipt.orderId>0 && line.planItemId>0);
  await api("/api/plans/"+invoice.clinical.planId+"/consent","POST",admin,201,{note:"Synthetic reviewed plan consent"});
  const visit=await api("/api/visits","POST",admin,201,{patientId:patient,patientName:"Synthetic image case"});
  const clinical="/api/visits/"+visit.id+"/clinical";
  const procedure={serviceId:service,doctorId:doctor,planItemId:line.planItemId,toothCode:27,quantity:1,
    labWork:{...work,expectedRevision:receipt.revision}};
  await api(clinical,"POST",admin,200,{action:"save",labPatientId:patient,labRequestKey:"image-visit-"+randomUUID(),procedures:[procedure]});
  const reviewed=await api(clinical,"GET",admin,200);
  assert.ok(reviewed.labSignVersion);
  await api(clinical,"POST",admin,200,{action:"sign",labSignVersion:reviewed.labSignVersion});
  for(let pass=0;pass<2;pass++) {
    const reopened=await api(clinical,"GET",admin,200);
    assert.equal(reopened.procedures[0].labWork.intentId,work.intentId);
    assert.equal(reopened.procedures[0].labWorkOrderId,receipt.orderId);
    assert.equal((await api("/api/invoices/"+invoice.id,"GET",admin,200)).items[0].id,line.id);
  }
  const replay=await api("/api/invoices","POST",admin,200,invoiceBody);
  assert.equal(replay.id,invoice.id);
  assert.equal(replay.labWork[0].orderId,receipt.orderId);
  const paymentBody={kind:"payment",currency:"YER",method:"cash",amount:"400",patientId:patient,invoiceId:invoice.id};
  const paymentKey="image-payment-"+randomUUID();
  const payment=await api("/api/payments","POST",admin,201,paymentBody,paymentKey);
  assert.equal((await api("/api/payments","POST",admin,200,paymentBody,paymentKey)).id,payment.id);
  assert.deepEqual((await pool.query("SELECT id FROM lab_orders WHERE patient_id=$1",[patient])).rows,[{id:receipt.orderId}]);
  assert.deepEqual((await pool.query("SELECT id,total_minor::text AS total FROM invoices WHERE patient_id=$1",[patient])).rows,[{id:invoice.id,total:"1000"}]);
  assert.deepEqual((await pool.query("SELECT id,amount_minor::text AS amount,currency FROM payments WHERE invoice_id=$1",[invoice.id])).rows,[{id:payment.id,amount:"400",currency:"YER"}]);
  console.log("Image lab/invoice: one intent, one order, one invoice of 1000 YER, one collection of 400 YER after replay; reception denied");
}
