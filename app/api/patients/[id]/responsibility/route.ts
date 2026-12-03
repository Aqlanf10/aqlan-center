import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  readPatientResponsibilitySettings,
  updatePatientCaseResponsibility,
} from "@/lib/patient-responsibility-settings";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { GovernanceError, governanceErrorResponse, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const unauthorized = () =>
  NextResponse.json(
    { message: "انتهت الجلسة. سجّل الدخول من جديد." },
    { status: 401, headers: NO_STORE_HEADERS },
  );

function parsePatientId(raw: string): number | null {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Slice 88b — Owner-Only Case Responsibility Settings (`clinical.case-responsibility.change`).
 * Verified Owner ONLY (non-owner admins receive 403).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const patientId = parsePatientId((await context.params).id);
  if (!patientId) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const snapshot = await readPatientResponsibilitySettings(getPool(), session, patientId);
    return NextResponse.json(snapshot, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof GovernanceError) return governanceErrorResponse(error);
    return NextResponse.json(
      { message: "تعذّر تحميل إعدادات الطبيب المسؤول عن الحالة." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const patientId = parsePatientId((await context.params).id);
  if (!patientId) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const source = (body ?? {}) as Record<string, unknown>;
  const caseKind = source.caseKind === "specialty" ? "specialty" : "ortho";
  const caseId = Number(source.caseId);
  const newDoctorId = Number(source.newDoctorId);

  try {
    const updated = await updatePatientCaseResponsibility(getPool(), session, patientId, {
      caseKind,
      caseId,
      newDoctorId,
      reason: source.reason,
      expectedSourceFingerprint: source.expectedSourceFingerprint,
    });
    return NextResponse.json(updated, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof GovernanceError) return governanceErrorResponse(error);
    return NextResponse.json(
      { message: "تعذّر تحديث الطبيب المسؤول عن الحالة." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
