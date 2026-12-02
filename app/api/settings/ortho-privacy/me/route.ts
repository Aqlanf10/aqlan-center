import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });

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
  });
}
