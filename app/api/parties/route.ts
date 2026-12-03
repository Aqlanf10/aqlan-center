import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createParty, listParties, recordAudit } from "@/lib/db";
import { PARTY_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { isPartyKind } from "@/lib/expenses";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS, omitKeys } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess();
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const kind = new URL(request.url).searchParams.get("kind");
  try {
    const parties = await listParties(isPartyKind(kind) ? kind : undefined);
    const canSeeAllCommissions = actor.isOwner || actor.effective["finance.commissions.view_all"] === true;
    const canSeeOwnCommission = actor.isOwner || actor.effective["finance.commissions.view_own"] === true;
    const ownPartyId = actor.clinicianPartyId ?? session.partyId ?? null;

    if (session.role === "reception" && !canSeeAllCommissions) {
      return NextResponse.json(
        parties.map(({ id, name, kind: partyKind, isActive }) => ({
          id,
          name,
          kind: partyKind,
          isActive,
        })),
        { headers: NO_STORE_HEADERS },
      );
    }
    if (!canSeeAllCommissions) {
      return NextResponse.json(
        parties.map((p) => {
          if (p.kind === "doctor" && !(canSeeOwnCommission && ownPartyId !== null && p.id === ownPartyId)) {
            return omitKeys(p as unknown as Record<string, unknown>, ["commissionPercent"]);
          }
          return p;
        }),
        { headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(parties, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الجهات." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    allOf: ["settings.finance.edit"],
    forbiddenMessage: "إدارة الجهات تتطلب صلاحية الإعدادات المالية.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  if (!actor.isOwner && session.role !== "admin") {
    return NextResponse.json({ message: "إدارة الجهات للمدير وحده." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الجهة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!isPartyKind(source.kind)) {
    return NextResponse.json({ message: "اختر نوع الجهة." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const percentRaw = Number(String(source.commissionPercent ?? 0).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
  if (!Number.isFinite(percentRaw) || percentRaw < 0 || percentRaw > 100) {
    return NextResponse.json({ message: "النسبة بين 0 و100." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const phone = typeof source.phone === "string" && source.phone.trim()
    ? source.phone.trim().slice(0, 40) : null;
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;

  try {
    const party = await createParty(
      { name, kind: source.kind, phone, commissionPercent: percentRaw, note },
      { actor: session.username, actorRole: session.role, reason: "إنشاء جهة" },
    );
    await recordAudit({
      action: "party.create",
      entity: "party", entityId: party.id, entityLabel: party.name,
      details: auditSnapshot(party as unknown as Record<string, unknown>, PARTY_AUDIT_FIELDS),
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(party, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الجهة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
