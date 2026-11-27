import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { recordAudit } from "@/lib/db";
import { logOrthoPrivacyAudit, revokeOrthoDelegationDb } from "@/lib/ortho-privacy-db";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });

  const { id } = await context.params;
  const res = await revokeOrthoDelegationDb(id, session);
  if (!res.ok) return NextResponse.json({ message: res.message }, { status: res.status });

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

  return NextResponse.json({ ok: true });
}
