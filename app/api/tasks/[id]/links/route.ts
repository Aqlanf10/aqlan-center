import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { addTaskLink, isTaskLinkKind, removeTaskLink } from "@/lib/hr";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * ربط المهمة بسجلٍّ موجود (مريض/أمر مختبر/بند مخزون): الوصول إلى السجل يُفحص
 * هنا على الخادم بصلاحيات سجلّه الأصلي — الربط لا يمنح وصولًا ولا يفتح سجلًا.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return jsonNoStore({ message: "رقم المهمة غير صالح." }, 400);
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (!isTaskLinkKind(source.linkKind)) {
    return NextResponse.json({ message: "نوع الرابط: مريض أو أمر مختبر أو بند مخزون." }, { status: 400 });
  }
  const linkId = Number(source.linkId);
  if (!Number.isInteger(linkId) || linkId <= 0) {
    return NextResponse.json({ message: "معرّف السجل المربوط غير صالح." }, { status: 400 });
  }

  try {
    const result = await addTaskLink(id, source.linkKind, linkId, session);
    if (!result.ok) return jsonNoStore({ message: result.error }, result.status);
    return jsonNoStore(result.value, 201);
  } catch {
    return jsonNoStore({ message: "فشل إنشاء الرابط." }, 500);
  }
}

/** فكّ رابطٍ بعينه عن المهمة. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess();
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return jsonNoStore({ message: "رقم المهمة غير صالح." }, 400);
  }
  const url = new URL(request.url);
  const linkId = Number(url.searchParams.get("linkId"));
  if (!Number.isInteger(linkId) || linkId <= 0) {
    return NextResponse.json({ message: "معرّف الرابط غير صالح." }, { status: 400 });
  }
  try {
    const result = await removeTaskLink(id, linkId, session);
    if (!result.ok) return jsonNoStore({ message: result.error }, result.status);
    return jsonNoStore({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر فكّ الرابط." }, { status: 500 });
  }
}
