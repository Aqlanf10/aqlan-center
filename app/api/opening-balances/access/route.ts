import { NextResponse } from "next/server";
import { getSettings } from "@/lib/db";
import { hasAnyLiveCap, NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (DAY1 review) هل يضيف هذا المستخدم الرصيد السابق أو يعدّله؟ — نموذج التسجيل يسأل
 * فيُخفي الحقل حين يُطفئ المدير الإعداد، بدل أن يُرفض التسجيل كله بعد تعبئته.
 */
export async function GET() {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { actor } = gate;
  const settings = await getSettings().catch(() => null);
  const receptionAllowed = settings?.["finance.reception_adds_opening_balance"] === "true";
  const edit = hasAnyLiveCap(actor, ["settings.finance.edit"]);
  const add = edit || (
    receptionAllowed
    && hasAnyLiveCap(actor, ["finance.invoices.create", "finance.payments.collect"])
  );
  return NextResponse.json({ add, edit }, { headers: NO_STORE_HEADERS });
}
