import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { updateInventoryItem } from "@/lib/db";
import { inventoryDetailWithLinks } from "@/lib/inventory-domain/read";
import { inventoryMovementForRead } from "@/lib/inventory-domain/presentation";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const readId = (raw: string): number | null => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** تفصيل بند: الرصيد المشتق، وسجل الحركات، ودفعات الصلاحية بما بقي فيها. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["inventory.view"],
    forbiddenMessage: "عرض تفاصيل المخزون غير متاح لصلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { actor } = guard;
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (!id) return jsonNoStore({ message: "رقم البند غير صالح." }, 400);
  try {
    const detail = await inventoryDetailWithLinks(id);
    if (!detail) return jsonNoStore({ message: "البند غير موجود." }, 404);
    const canSeeValue = hasAnyLiveCap(actor, ["inventory.value.view"]);
    return jsonNoStore({ ...detail, movements: detail.movements.map(movement => inventoryMovementForRead(movement, canSeeValue)) });
  } catch {
    return jsonNoStore({ message: "تعذّر تحميل تفاصيل البند." }, 500);
  }
}

/**
 * تعديل بيانات البند — بياناتُ وصفٍ فقط: الاسم والوحدة والحدّ والتفعيل.
 * لا رصيدًا هنا ولا في أي مسار: الرصيد حصيلةُ حركاتٍ أو مرفوض الدستور (ZONE_D).
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["inventory.manage"],
    forbiddenMessage: "تعديل البنود للمدير والاستقبال.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id: rawId } = await context.params;
  const id = readId(rawId);
  if (!id) return jsonNoStore({ message: "رقم البند غير صالح." }, 400);

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const patch: Parameters<typeof updateInventoryItem>[1] = {};
  if (typeof source.name === "string" && source.name.trim()) patch.name = source.name.trim().slice(0, 120);
  if (typeof source.category === "string" && source.category.trim()) patch.category = source.category.trim().slice(0, 40);
  if (typeof source.unit === "string" && source.unit.trim()) patch.unit = source.unit.trim().slice(0, 20);
  if (source.minLevel !== undefined) {
    const minLevel = Number(source.minLevel);
    if (!Number.isFinite(minLevel) || minLevel < 0) {
      return jsonNoStore({ message: "حد الطلب رقمٌ لا يقل عن صفر." }, 400);
    }
    patch.minLevel = minLevel;
  }
  if (source.note !== undefined) {
    patch.note = typeof source.note === "string" && source.note.trim()
      ? source.note.trim().slice(0, 300) : null;
  }
  if (source.isActive !== undefined) patch.isActive = Boolean(source.isActive);

  try {
    const item = await updateInventoryItem(id, patch, session.username);
    if (!item) return jsonNoStore({ message: "البند غير موجود." }, 404);
    return jsonNoStore(item);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "historical_unit_change") {
      return jsonNoStore({ code: "historical_unit_change", message: "وحدة الصنف مرتبطة بحركات تاريخية. تحتاج تحويلًا معتمدًا يحفظ معنى الكميات السابقة." }, 409);
    }
    return jsonNoStore({ message: "تعذّر تعديل البند. أعد المحاولة." }, 500);
  }
}
