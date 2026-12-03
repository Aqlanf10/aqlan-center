import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { rebookPlannedVisit } from "@/lib/planned-visit-rebooking";
import { parsePlannedRebookIntent } from "@/lib/planned-visit-rebooking-contract";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["appointments.create"],
    forbiddenMessage: "غير مصرّح لك بإعادة الحجز.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  const { id } = await context.params;
  if (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647) return jsonNoStore({ message: "رقم الجلسة غير صالح." }, 400);
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); }
  catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const intent = parsePlannedRebookIntent(Number(id), body);
  if (!intent) return jsonNoStore({ message: "أدخل التاريخ والوقت وسبب إعادة الحجز بشكل صحيح، ثم أعد المحاولة." }, 400);
  try {
    const result = await rebookPlannedVisit(intent, session);
    if (!result.ok) return jsonNoStore({ message: result.message, ...(result.conflict ? { conflict: result.conflict } : {}) }, result.status);
    return jsonNoStore(
      { appointmentId: result.appointmentId, title: result.title, replayed: result.replayed },
      result.replayed ? 200 : 201,
    );
  } catch {
    return jsonNoStore({ message: "تعذّر تأكيد إعادة الحجز. أعد المحاولة نفسها للتحقق دون إنشاء موعد مكرر." }, 500);
  }
}
