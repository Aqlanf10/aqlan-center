import { NextResponse } from "next/server";
import { listCephReferenceSets } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET() {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "clinical.record.view", "patients.documents.view"],
  });
  if (!gate.ok) return gate.response;
  try {
    const sets = await listCephReferenceSets();
    return jsonNoStore({ sets });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المجموعات المرجعية." }, { status: 500 });
  }
}
