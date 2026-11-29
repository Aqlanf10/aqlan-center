import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import {
  listStaffAccessAudit,
  loadUserStaffAccessById,
  resolveLiveStaffAccess,
  saveStaffAccessChanges,
} from "@/lib/staff-access-server";

export const dynamic = "force-dynamic";

const unauthorized = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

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
  const userId = parseUserId(rawId);
  if (!userId) {
    return NextResponse.json({ message: "رقم الموظف غير صالح." }, { status: 400 });
  }

  try {
    const actor = await resolveLiveStaffAccess(session);
    if (!actor || (!actor.isOwner && !actor.effective["staff.view"])) {
      return NextResponse.json({ message: "عرض صلاحيات الطاقم غير مصرّح لحسابك." }, { status: 403 });
    }

    const [target, recentAudit] = await Promise.all([
      loadUserStaffAccessById(userId),
      listStaffAccessAudit({ targetUserId: userId, limit: 25 }),
    ]);

    if (!target) {
      return NextResponse.json({ message: "حساب الموظف غير موجود." }, { status: 404 });
    }

    return NextResponse.json(
      { actor, staff: target, target, audit: recentAudit, recentAudit },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل تفاصيل صلاحيات الموظف." }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const actor = await resolveLiveStaffAccess(session);
  if (!actor || (!actor.isOwner && !actor.effective["staff.permissions.edit"])) {
    return NextResponse.json(
      { code: "forbidden", message: "لا تملك صلاحية تعديل صلاحيات الطاقم." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const { id: rawId } = await context.params;
  const targetUserId = parseUserId(rawId);
  if (!targetUserId) {
    return NextResponse.json({ message: "رقم الموظف غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const source = (body ?? {}) as Record<string, unknown>;
  const expectedVersion = Number(source.expectedVersion);
  const rawDesired =
    Object.prototype.hasOwnProperty.call(source, "desiredCapabilities")
      ? source.desiredCapabilities
      : Object.prototype.hasOwnProperty.call(source, "capabilities")
        ? source.capabilities
        : null;
  const desiredCapabilities = rawDesired as Readonly<Partial<Record<string, unknown>>>;
  const reason = typeof source.reason === "string" ? source.reason : null;

  try {
    const result = await saveStaffAccessChanges({
      actorSession: session,
      targetUserId,
      expectedVersion,
      desiredCapabilities,
      patientScope: source.patientScope,
      appointmentScope: source.appointmentScope,
      reason,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          code: result.code,
          message: result.message,
          ...(result.missingPrerequisites ? { missingPrerequisites: result.missingPrerequisites } : {}),
          ...(result.current ? { current: result.current } : {}),
        },
        { status: result.status, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const recentAudit = await listStaffAccessAudit({ targetUserId, limit: 25 }).catch(() => []);
    return NextResponse.json(
      {
        staff: result.snapshot,
        target: result.snapshot,
        added: result.added,
        removed: result.removed,
        audit: recentAudit,
        recentAudit,
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ تعديلات الصلاحيات." }, { status: 500 });
  }
}
