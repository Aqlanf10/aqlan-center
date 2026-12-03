import { NextResponse } from "next/server";
import { cancelProviderBlock } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.operational.edit", "hr.attendance.manage"],
    forbiddenMessage: "إلغاء الحجب للمدير وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const { id } = await context.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ message: "رقم الحجب غير صالح." }, { status: 400 });
  }
  try {
    const result = await cancelProviderBlock(id, {
      actor: session.username, actorRole: session.role,
    });
    if (result.ok) return jsonNoStore({ ok: true });
    return jsonNoStore(
      {
        message: result.reason === "already_cancelled"
          ? "هذا الحجب مُلغى سلفًا." : "الحجب غير موجود.",
      },
      result.reason === "already_cancelled" ? 409 : 404,
    );
  } catch {
    return NextResponse.json({ message: "تعذّر إلغاء الحجب. أعد المحاولة." }, { status: 500 });
  }
}
