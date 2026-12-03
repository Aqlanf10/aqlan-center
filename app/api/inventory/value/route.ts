import { NextResponse } from "next/server";
import { readInventoryValuation } from "@/lib/inventory-domain/read";
import { CLINIC_BASE_CURRENCY } from "@/lib/money";
import { hasLiveCapability } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * قيمةُ ما في المخزن — محجوزة لحامل `inventory.value.view` أو المالك.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (!(await hasLiveCapability(session, "inventory.value.view"))) {
    return NextResponse.json({ message: "قيمة المخزون للمدير وحده." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  try {
    const baseCurrency = CLINIC_BASE_CURRENCY;
    const valuation = await readInventoryValuation();
    return NextResponse.json({ ...valuation, baseCurrency }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حساب قيمة المخزون." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
