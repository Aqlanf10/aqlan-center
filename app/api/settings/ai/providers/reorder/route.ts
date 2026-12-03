import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { reorderAiProviders } from "@/lib/ai-providers/registry";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "إعادة ترتيب الأولويات للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown = null;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const { orderedIds } = (body ?? {}) as { orderedIds?: string[] };
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return NextResponse.json({ message: "قائمة المعرفات مطلوبة." }, { status: 400 });
  }

  try {
    await reorderAiProviders(orderedIds, session.username);
    return jsonNoStore({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { message: `تعذّر حفظ الترتيب: ${(err as Error).message}` },
      { status: 500 },
    );
  }
}
