import { NextResponse } from "next/server";
import { myClinicalWork } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (REF-1/REF-2) «عملي السريري»: المحالة إليّ، والتي أحلتُها ولم تعد، والتي عادت إليّ ولم أطّلع عليها،
 * ومرضاي اليوم مع سياق إحالتهم.
 */
export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.record.view", "clinical.ortho.view"],
    forbiddenMessage: "قائمة الإحالات الشخصية للأطباء والمخوّلين سريريًا.",
  });
  if (!guard.ok) return guard.response;
  const { actor } = guard;
  if (!actor.partyId) {
    return NextResponse.json({ toMe: [], sentOpen: [], returnedToMe: [], today: [] }, { headers: NO_STORE_HEADERS });
  }
  try {
    return NextResponse.json(await myClinicalWork(actor.partyId), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الإحالات." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
