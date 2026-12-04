import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createParty, listParties, recordAudit } from "@/lib/db";
import { PARTY_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { isPartyKind } from "@/lib/expenses";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { canonicalFinanceRoute } from "@/lib/canonical-finance-http";
import { commandCanonicalPartyCreate, readCanonicalParties } from "@/lib/canonical-finance-operations";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const canonical = await canonicalFinanceRoute(
    null,
    (handle) => readCanonicalParties(handle, new URL(request.url).searchParams),
    "تعذّر تحميل الجهات.",
  );
  if (canonical) return canonical;
  const session = await requireSession();
  if (!session) return denied();
  const kind = new URL(request.url).searchParams.get("kind");
  try {
    const parties = await listParties(isPartyKind(kind) ? kind : undefined);
    if (session.role === "reception") {
      return NextResponse.json(
        parties.map(({ id, name, kind: partyKind, isActive }) => ({
          id,
          name,
          kind: partyKind,
          isActive,
        })),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (!isAdmin(session.role)) {
      return NextResponse.json(
        parties.map((p) => {
          if (p.kind === "doctor" && p.id !== session.partyId) {
            return { ...p, commissionPercent: 0 };
          }
          return p;
        }),
      );
    }
    return NextResponse.json(parties);
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الجهات." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const canonical = await canonicalFinanceRoute(
    request,
    (handle, body) => commandCanonicalPartyCreate(handle, body),
    "تعذّر حفظ الجهة.",
    201,
  );
  if (canonical) return canonical;
  const session = await requireSession();
  if (!session) return denied();
  // نسبة العمولة تحكم ما يُصرف للأطباء شهريًا، فإنشاء الجهات وتعديلها للمدير وحده.
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إدارة الجهات للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الجهة." }, { status: 400 });
  }
  if (!isPartyKind(source.kind)) {
    return NextResponse.json({ message: "اختر نوع الجهة." }, { status: 400 });
  }

  const percentRaw = Number(String(source.commissionPercent ?? 0).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
  // نسبة فوق المئة أو سالبة تعني عمولة تفوق قيمة العمل نفسه — خطأ إدخال لا سياسة.
  if (!Number.isFinite(percentRaw) || percentRaw < 0 || percentRaw > 100) {
    return NextResponse.json({ message: "النسبة بين 0 و100." }, { status: 400 });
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
    // (P1-4) إنشاء الجهة نفسه يُدقَّق (سجلّ النسبة الزمني لا يغني عنه لغير الأطباء).
    await recordAudit({
      action: "party.create",
      entity: "party", entityId: party.id, entityLabel: party.name,
      details: auditSnapshot(party as unknown as Record<string, unknown>, PARTY_AUDIT_FIELDS),
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(party, { status: 201 });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الجهة." }, { status: 500 });
  }
}
