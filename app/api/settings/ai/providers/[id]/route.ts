import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  getAiProvider,
  saveAiProvider,
  deleteAiProvider,
  toAiProviderView,
  validateProviderInput,
} from "@/lib/ai-providers/registry";
import type { AiProviderInput } from "@/lib/ai-providers/types";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "تعديل مزود الذكاء الاصطناعي للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const { id } = await params;
  const existing = await getAiProvider(id);
  if (!existing) {
    return NextResponse.json({ message: "المزود غير موجود." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح (JSON غير صحيح)." }, { status: 400 });
  }

  const input = (body ?? {}) as AiProviderInput;
  input.id = id; // تثبيت الـ id الأصلي
  const validationProblem = validateProviderInput(input);
  if (validationProblem) {
    return NextResponse.json({ message: validationProblem }, { status: 400 });
  }

  try {
    const updated = await saveAiProvider(input, session.username, session.role);
    return NextResponse.json({
      ok: true,
      provider: toAiProviderView(updated),
    });
  } catch (err) {
    return NextResponse.json(
      { message: `تعذّر تحديث المزود: ${(err as Error).message}` },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "حذف مزود الذكاء الاصطناعي للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const { id } = await params;
  const result = await deleteAiProvider(id, session.username, session.role);
  if (!result.ok) {
    return jsonNoStore({ message: result.message || "تعذر الحذف." }, 400);
  }

  return jsonNoStore({ ok: true });
}
