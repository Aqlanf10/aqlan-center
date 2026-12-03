import { NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { canAccessPatient } from "@/lib/patient-access";
import { listReturnBookingContexts, parseReturnBookingSource, readReturnBookingContext } from "@/lib/return-booking-context";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["appointments.view", "appointments.create", "clinical.record.view"],
    forbiddenMessage: "غير مصرّح لك بحجز موعد.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  const { id } = await context.params;
  if (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647) {
    return json({ message: "رقم المريض غير صالح." }, 400);
  }
  const patientId = Number(id);
  const params = new URL(request.url).searchParams;
  if (
    [...params.keys()].some((key) => !["kind", "sourceId", "originKind", "originId"].includes(key)) ||
    [...new Set(params.keys())].some((key) => params.getAll(key).length !== 1)
  ) {
    return json({ message: "سياق الحجز غير صالح." }, 400);
  }
  const source =
    params.has("kind") || params.has("sourceId")
      ? parseReturnBookingSource({ kind: params.get("kind"), id: Number(params.get("sourceId")) })
      : null;
  const origin =
    params.has("originKind") || params.has("originId")
      ? parseReturnBookingSource({ kind: params.get("originKind"), id: Number(params.get("originId")) })
      : undefined;
  if (
    ((params.has("kind") || params.has("sourceId")) && !source) ||
    ((params.has("originKind") || params.has("originId")) && (!origin || !source))
  ) {
    return json({ message: "سياق الحجز غير صالح." }, 400);
  }
  try {
    if (!(await canAccessPatient(session, patientId))) {
      return json({ message: "غير مصرّح لك بملف هذا المريض." }, 403);
    }
    await ensureSchema();
    if (!source) return json({ contexts: await listReturnBookingContexts(getPool(), patientId) });
    const result = await readReturnBookingContext(getPool(), patientId, source, { origin: origin ?? undefined });
    return json(result, result.ok ? 200 : 409);
  } catch {
    return json({ message: "تعذّر التحقق من الطبيب المسؤول. حدّث السياق وأعد المحاولة." }, 500);
  }
}
