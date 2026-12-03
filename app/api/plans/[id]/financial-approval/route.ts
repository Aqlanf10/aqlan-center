import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { isCurrency } from "@/lib/money";
import { approveAgreement, type AgreementSource, type PlanApprovalInsuranceInput } from "@/lib/approved-agreements";
import { DebtRepaymentError } from "@/lib/debt-installments-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
export const dynamic="force-dynamic";
const jsonNoStore=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:NO_STORE_HEADERS});
export async function POST(request:Request,context:{params:Promise<{id:string}>}){
  const gate=await requireLiveGovernanceAccess({
    anyOf:["finance.invoices.create"],
    forbiddenMessage:"الاعتماد المالي للإدارة والاستقبال.",
  });
  if(!gate.ok)return gate.response;
  const {session}=gate;
  try{
    const body=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);
    if(!body||typeof body!=="object"||Array.isArray(body))throw new DebtRepaymentError("invalid","طلب غير صالح.");
    const value=body as Record<string,unknown>;
    if(Object.keys(value).some(key=>!["expectedTotalMinor","currency","source","reason","insuranceApproval"].includes(key))
      ||!isCurrency(value.currency)||typeof value.expectedTotalMinor!=="number"||typeof value.reason!=="string"
      ||!value.source||typeof value.source!=="object"||Array.isArray(value.source))throw new DebtRepaymentError("invalid","راجع مبلغ الاتفاق وعملته ومصدره.");
    const source=value.source as Record<string,unknown>;
    if(source.kind!=="new"&&source.kind!=="invoice"&&source.kind!=="opening"
      ||Object.keys(source).some(key=>!["kind",...(source.kind==="invoice"?["invoiceId"]:source.kind==="opening"?["historicalPaidMinor"]:[])].includes(key)))throw new DebtRepaymentError("invalid","مصدر غير صالح.");
    let insuranceApproval: PlanApprovalInsuranceInput | null = null;
    if (value.insuranceApproval !== undefined && value.insuranceApproval !== null) {
      if (typeof value.insuranceApproval !== "object" || Array.isArray(value.insuranceApproval)) {
        throw new DebtRepaymentError("invalid", "بيانات موافقة التأمين غير صالحة.");
      }
      const ins = value.insuranceApproval as Record<string, unknown>;
      if (Object.keys(ins).some((k) => !["insuranceCompanyId", "approvalNumber", "approvalDate", "approvedMinor", "note"].includes(k))) {
        throw new DebtRepaymentError("invalid", "حقول موافقة التأمين غير صالحة.");
      }
      insuranceApproval = {
        insuranceCompanyId: Number(ins.insuranceCompanyId),
        approvalNumber: typeof ins.approvalNumber === "string" ? ins.approvalNumber : "",
        approvalDate: typeof ins.approvalDate === "string" ? ins.approvalDate : "",
        approvedMinor: Number(ins.approvedMinor),
        note: typeof ins.note === "string" ? ins.note : null,
      };
    }
    const result=await approveAgreement({planId:Number((await context.params).id),expectedTotalMinor:value.expectedTotalMinor,currency:value.currency,
      source:source as AgreementSource,reason:value.reason,idempotencyKey:request.headers.get("idempotency-key")??"",session,insuranceApproval});
    return jsonNoStore({
      planId:result.agreement.plan_id,
      replayed:result.replayed,
      ...("insuranceApproval" in result && result.insuranceApproval ? { insuranceApproval: result.insuranceApproval } : {}),
      ...("creditBalanceAlert" in result && result.creditBalanceAlert ? { creditBalanceAlert: result.creditBalanceAlert } : {}),
    },result.replayed?200:201);
  }catch(error){
    const bounded=bodyErrorResponse(error);if(bounded)return bounded;
    if(error instanceof DebtRepaymentError)return jsonNoStore({message:error.message,code:error.code},error.code==="unauthorized"?403:error.code==="invalid"?400:409);
    return jsonNoStore({message:"تعذّر اعتماد الأصل. أعد الطلب نفسه؛ حدّث الخطة للتحقق قبل إنشاء طلب آخر."},500);
  }
}
