import { NextResponse } from "next/server";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const url = new URL(request.url);
  const scope = {
    patientId: url.searchParams.get("patientId") || undefined,
    caseNumber: url.searchParams.get("caseNumber") || undefined,
    doctorName: url.searchParams.get("doctorName") || undefined,
    branchId: url.searchParams.get("branchId") || undefined,
    section: url.searchParams.get("section") || undefined,
    tab: url.searchParams.get("tab") || undefined,
    field: url.searchParams.get("field") || undefined,
    operation: url.searchParams.get("operation") || undefined,
  };

  const resolved = await resolveSessionOrthoPermissions(session, scope);
  return NextResponse.json({
    permissions: resolved.permissions,
    fieldMatrix: resolved.fieldMatrix,
    isOwner: resolved.isOwner,
    canManagePrivacy: resolved.canManagePrivacy,
    blindEntryMode: resolved.blindEntryMode,
  }, { headers: NO_STORE_HEADERS });
}
