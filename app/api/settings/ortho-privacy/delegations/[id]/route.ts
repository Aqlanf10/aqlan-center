import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { logOrthoPrivacyAudit, revokeOrthoDelegationDb } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["staff.permissions.edit"],
    forbiddenMessage: "إلغاء تفويضات خصوصية التقويم يتطلب صلاحية إدارة الصلاحيات.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const { id } = await context.params;
  const res = await revokeOrthoDelegationDb(id, session);
  if (!res.ok) return NextResponse.json({ message: res.message }, { status: res.status, headers: NO_STORE_HEADERS });

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "REVOKE",
    details: `Revoked delegation ${id}`,
  });

  await recordAudit({
    action: "ortho.privacy.delegation_revoke",
    entity: "ortho_permission_delegation",
    entityId: id,
    details: {},
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
