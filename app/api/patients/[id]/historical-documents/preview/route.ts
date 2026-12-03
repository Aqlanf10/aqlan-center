import {NextResponse} from "next/server";
import {NO_STORE_HEADERS, requireLiveGovernanceAccess} from "@/lib/staff-governance";
import {readJsonBody} from "@/lib/http-body";
import {JSON_BODY_LIMIT_BYTES} from "@/lib/security-limits";
import {previewHistoricalDocument} from "@/lib/legacy-treatment-document-db";
import {DebtRepaymentError} from "@/lib/debt-installments-db";
import {historicalDocumentError} from "@/lib/historical-document-http";
export const dynamic="force-dynamic";
export async function POST(request:Request,context:{params:Promise<{id:string}>}){
  const guard=await requireLiveGovernanceAccess({anyOf:["finance.invoices.create","finance.patient_balance.view","settings.finance.edit"],forbiddenMessage:"معاينة الاتفاق للمدير والاستقبال المخوّل."});
  if(!guard.ok)return guard.response;
  const {session}=guard;
  try{const patientId=Number((await context.params).id);if(!Number.isSafeInteger(patientId)||patientId<=0)throw new DebtRepaymentError("invalid","رقم المريض غير صالح.");
    const source=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);if(!source||typeof source!=="object"||Array.isArray(source))throw new DebtRepaymentError("invalid","طلب غير صالح.");
    if((source as Record<string,unknown>).patientId!==patientId)throw new DebtRepaymentError("invalid","هوية المريض لا تطابق الطلب.");
    return NextResponse.json(await previewHistoricalDocument(patientId,source as Record<string,unknown>,session),{headers:NO_STORE_HEADERS});
  }catch(error){return historicalDocumentError(error);}
}
