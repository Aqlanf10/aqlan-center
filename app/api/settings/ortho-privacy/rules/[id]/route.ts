import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readBoundedBody } from "@/lib/http-body";
import { recordAudit } from "@/lib/db";
import {
  logOrthoPrivacyAudit,
  resolveSessionOrthoPermissions,
  revokeOrthoPermissionRuleDb,
} from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["staff.permissions.edit"],
    forbiddenMessage: "غير مصرّح بإلغاء قواعد الخصوصية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const resolved = await resolveSessionOrthoPermissions(session);
  if (!resolved.canManagePrivacy) {
    return NextResponse.json({ message: "غير مصرّح بإلغاء قواعد الخصوصية." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const { id } = await context.params;
  let reason = "";
  try {
    const raw = await readBoundedBody(request, SETTINGS_BODY_LIMIT_BYTES);
    if (raw.length > 0) {
      const body = JSON.parse(raw.toString("utf8")) as { reason?: string };
      reason = (body.reason || "").trim();
    }
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    reason = "إلغاء القاعدة";
  }
  if (!reason) reason = "إلغاء القاعدة";

  const result = await revokeOrthoPermissionRuleDb(id, session);
  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "REVOKE",
    reason,
    details: `Revoked rule ${id}`,
  });

  await recordAudit({
    action: "ortho.privacy.rule_revoke",
    entity: "ortho_permission_rule",
    entityId: id,
    details: { reason },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
