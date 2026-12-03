import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { loadAdministrativeTargetState, saveStaffAccountChange } from "@/lib/staff-account-editor";
import { GovernanceError, governanceErrorResponse, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const unauthorized = () =>
  NextResponse.json(
    { message: "انتهت الجلسة. سجّل الدخول من جديد." },
    { status: 401, headers: NO_STORE_HEADERS },
  );

function parseUserId(raw: string): number | null {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const { id: rawId } = await context.params;
  const targetUserId = parseUserId(rawId);
  if (!targetUserId) {
    return NextResponse.json({ message: "رقم الموظف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const actor = await resolveLiveStaffAccess(session);
    if (!actor || (!actor.isOwner && !actor.effective["staff.view"])) {
      return NextResponse.json(
        { message: "عرض بيانات حسابات الطاقم غير مصرّح لحسابك." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }

    const pool = getPool();
    const [target, doctorsRes] = await Promise.all([
      loadAdministrativeTargetState(pool, targetUserId),
      pool.query<{ id: number; name: string }>(
        `SELECT id, name FROM parties WHERE kind = 'doctor' AND is_active = true ORDER BY name ASC, id ASC`,
      ),
    ]);

    if (!target) {
      return NextResponse.json({ message: "حساب الموظف غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    return NextResponse.json(
      {
        account: target,
        canEditProfile: actor.isOwner || actor.effective["staff.profile.edit"],
        canToggleActive: actor.isOwner || actor.effective["staff.accounts.disable"],
        canChangeRoleOrClinician: actor.isOwner,
        doctors: doctorsRes.rows.map((row) => ({ id: Number(row.id), name: row.name })),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { message: "تعذّر تحميل بيانات حساب الموظف." },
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

  const { id: rawId } = await context.params;
  const targetUserId = parseUserId(rawId);
  if (!targetUserId) {
    return NextResponse.json({ message: "رقم الموظف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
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
  const rawChanges =
    source.changes && typeof source.changes === "object" && !Array.isArray(source.changes)
      ? (source.changes as Record<string, unknown>)
      : Object.fromEntries(
          Object.entries(source).filter(([k]) => k !== "expectedState" && k !== "reason"),
        );

  try {
    const result = await saveStaffAccountChange(getPool(), {
      actorSession: session,
      targetUserId,
      changes: rawChanges,
      expectedState: source.expectedState,
      reason: source.reason,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          code: result.code,
          message: result.message,
          ...(result.disallowedFields ? { disallowedFields: result.disallowedFields } : {}),
          ...(result.current ? { current: result.current } : {}),
        },
        { status: result.status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        account: result.account,
        changedFields: result.changedFields,
        sessionsRevoked: result.sessionsRevoked,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    if (error instanceof GovernanceError) {
      return governanceErrorResponse(error);
    }
    return NextResponse.json(
      { message: "تعذّر حفظ تعديلات حساب الموظف." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
