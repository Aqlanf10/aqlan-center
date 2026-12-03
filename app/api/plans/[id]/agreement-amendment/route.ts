import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { readAgreementAmendment, saveAgreementAmendment, readAgreementAmendmentAttemptStatus } from "@/lib/agreement-amendment-db";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";
export const dynamic="force-dynamic";
type C={params:Promise<{id:string}>};
const id=async(ctx:C)=>Number((await ctx.params).id);
const ADMIN_ONLY="يتطلب تعديل اتفاق العلاج صلاحية إدارة الاتفاقيات والفواتير.";
const errorResponse=(e:unknown)=>{
 const bounded=bodyErrorResponse(e);if(bounded)return bounded;
 if(e instanceof DebtRepaymentError)return NextResponse.json({message:e.message,code:e.code},
  {status:e.code==="unauthorized"?403:e.code==="missing"?404:e.code==="invalid"?400:409,headers:NO_STORE_HEADERS});
 return NextResponse.json({message:"نتيجة التعديل غير مؤكدة؛ أعد نفس الطلب بالمفتاح المحفوظ أو افحص الحالة قبل أي طلب جديد."},{status:500,headers:NO_STORE_HEADERS});
};
export async function GET(_request:Request,ctx:C){
 const guard=await requireLiveGovernanceAccess({
  anyOf:["finance.invoices.view","finance.patient_balance.view","finance.invoices.edit"],
  forbiddenMessage:ADMIN_ONLY,
 });
 if(!guard.ok)return guard.response;
 try{return NextResponse.json(await readAgreementAmendment(await id(ctx),guard.session),{headers:NO_STORE_HEADERS});}catch(e){return errorResponse(e);}
}
export async function POST(request:Request,ctx:C){
 const guard=await requireLiveGovernanceAccess({
  allOf:["finance.invoices.edit","settings.finance.edit"],
  forbiddenMessage:ADMIN_ONLY,
 });
 if(!guard.ok)return guard.response;
 if(!guard.actor.isOwner && guard.session.role!=="admin")return NextResponse.json({message:ADMIN_ONLY,code:"unauthorized"},{status:403,headers:NO_STORE_HEADERS});
 try{
  const data=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);
  if(!data||typeof data!=="object"||Array.isArray(data))return NextResponse.json({message:"طلب غير صالح"},{status:400,headers:NO_STORE_HEADERS});
  const value=data as Record<string,unknown>;
  const result=await saveAgreementAmendment(await id(ctx),value as never,guard.session);
  return NextResponse.json(result,{status:result.replayed?200:201,headers:NO_STORE_HEADERS});
 }catch(e){return errorResponse(e);}
}

/** Only an exact server-committed rejection record permits a fresh key. */
export async function PUT(request:Request,ctx:C){
 const guard=await requireLiveGovernanceAccess({
  allOf:["finance.invoices.edit","settings.finance.edit"],
  forbiddenMessage:ADMIN_ONLY,
 });
 if(!guard.ok)return guard.response;
 if(!guard.actor.isOwner && guard.session.role!=="admin")return NextResponse.json({message:ADMIN_ONLY,code:"unauthorized"},{status:403,headers:NO_STORE_HEADERS});
 try{
  const value=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);
  if(!value||typeof value!=="object"||Array.isArray(value))
    return NextResponse.json({message:"طلب غير صالح"},{status:400,headers:NO_STORE_HEADERS});
  const status=await readAgreementAmendmentAttemptStatus(await id(ctx),value as never,guard.session);
  return NextResponse.json(status,{headers:NO_STORE_HEADERS});
 }catch(e){return errorResponse(e);}
}
