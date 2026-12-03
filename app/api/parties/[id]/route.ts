import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getParty, recordAudit, updateParty } from "@/lib/db";
import { PARTY_AUDIT_FIELDS, auditChanges } from "@/lib/audit-diff";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "إدارة الجهات للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return jsonNoStore({ message: "رقم الجهة غير صالح." }, 400);
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const patch: {
    name?: string; phone?: string | null; commissionPercent?: number;
    note?: string | null; isActive?: boolean;
  } = {};

  if (typeof source.name === "string") {
    const name = source.name.trim();
    if (!name || name.length > 120) {
      return jsonNoStore({ message: "اكتب اسم الجهة." }, 400);
    }
    patch.name = name;
  }
  if (typeof source.phone === "string") patch.phone = source.phone.trim().slice(0, 40) || null;
  if (typeof source.note === "string") patch.note = source.note.trim().slice(0, 300) || null;
  if (typeof source.isActive === "boolean") patch.isActive = source.isActive;
  if (source.commissionPercent !== undefined) {
    const percent = Number(String(source.commissionPercent).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      return jsonNoStore({ message: "النسبة بين 0 و100." }, 400);
    }
    patch.commissionPercent = percent;
  }

  if (Object.keys(patch).length === 0) {
    return jsonNoStore({ message: "لا يوجد ما يُحدَّث." }, 400);
  }

  try {
    /* (P0-1) تغيير النسبة مستقبليٌّ ومدقَّق (قبل/بعد/السريان) داخل updateParty،
       والسبب إن أُرسل يُحمل معه. */
    const reason = typeof source.reason === "string" && source.reason.trim()
      ? source.reason.trim().slice(0, 300) : null;
    const before = await getParty(id);
    const updated = await updateParty(id, patch, {
      actor: session.username, actorRole: session.role, reason,
    });
    if (!updated) return jsonNoStore({ message: "الجهة غير موجودة." }, 404);
    // (P1-4) الاسم والهاتف والتفعيل والملاحظة كانت تتغيّر بلا أثر؛ النسبة لها سجلّها الزمني أيضًا.
    const changes = auditChanges(
      before as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>,
      PARTY_AUDIT_FIELDS,
    );
    if (Object.keys(changes).length > 0) {
      await recordAudit({
        action: "party.update",
        entity: "party", entityId: id, entityLabel: updated.name,
        details: { ...changes, ...(reason ? { السبب: reason } : {}) },
        actor: session.username, actorRole: session.role,
      });
    }
    return jsonNoStore(updated);
  } catch {
    return jsonNoStore({ message: "تعذّر حفظ التعديل." }, 500);
  }
}
