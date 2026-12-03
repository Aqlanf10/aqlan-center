import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  listLapsedPatients,
  listMissedAppointments,
  listOpenPastAppointments,
  markAppointmentFollowedUp,
  markPatientRecalled,
  recordAudit,
} from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { LAPSE_OPTIONS } from "@/lib/recall";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["appointments.view", "patients.view"],
    forbiddenMessage: "عرض قائمة المتابعة ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;
  const requested = Number(new URL(request.url).searchParams.get("weeks") ?? 6);
  // المدة من قائمة مغلقة لا من الطلب مباشرة: رقمٌ ضخم يجعل الاستعلام يمسح الجدول كله.
  const weeks = (LAPSE_OPTIONS as readonly number[]).includes(requested) ? requested : 6;

  try {
    /* المعلّقة أوّلًا في الشاشة لأنها أوّل المسار: موعدٌ يُغلق بـ«لم يحضر» يصير
       متغيّبًا فيُتصل به. وتُحمَّل معهما في طلبٍ واحد — شاشةُ متابعةٍ تحتاج ثلاثة
       طلبات لتكتمل تُقرأ ناقصةً في أثناء التحميل. */
    const [openPastRaw, missedRaw, lapsedRaw] = await Promise.all([
      listOpenPastAppointments(),
      listMissedAppointments(),
      listLapsedPatients(weeks),
    ]);
    if (actor.patientScope === "all") {
      return NextResponse.json(
        { openPast: openPastRaw, missed: missedRaw, lapsed: lapsedRaw, weeks },
        { headers: NO_STORE_HEADERS },
      );
    }
    const accessCache = new Map<number, boolean>();
    const patientIds = new Set<number>([
      ...openPastRaw.map((row) => row.patientId),
      ...missedRaw.map((row) => row.patientId),
      ...lapsedRaw.map((row) => row.patientId),
    ]);
    for (const patientId of patientIds) {
      accessCache.set(patientId, await canAccessPatient(session, patientId).catch(() => false));
    }
    const allowed = (row: { patientId: number }) => accessCache.get(row.patientId) === true;
    return NextResponse.json({
      openPast: openPastRaw.filter(allowed),
      missed: missedRaw.filter(allowed),
      lapsed: lapsedRaw.filter(allowed),
      weeks,
    }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل قائمة المتابعة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/** يسجّل أن المتابعة تمّت — يُستدعى بعد فتح واتساب أو بعد المكالمة، لا قبلهما. */
export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["appointments.edit", "appointments.create", "patients.edit"],
    forbiddenMessage: "تسجيل المتابعة ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const kind = typeof source.kind === "string" ? source.kind : "";
  const id = Number(source.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const done = kind === "missed"
      ? await markAppointmentFollowedUp(id)
      : kind === "lapsed"
        ? await markPatientRecalled(id)
        : null;
    if (done === null) return NextResponse.json({ message: "نوع غير معروف." }, { status: 400, headers: NO_STORE_HEADERS });
    if (!done) return NextResponse.json({ message: "السجل غير موجود أو تغيّرت حالته." }, { status: 409, headers: NO_STORE_HEADERS });
    // (TD-06) من تابع المريض ومتى — كما تُسجَّل متابعة عروض العلاج.
    await recordAudit({
      action: "recall.contact", entity: kind === "missed" ? "appointment" : "patient", entityId: id,
      details: { النوع: kind === "missed" ? "موعد فائت" : "انقطاع" },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تسجيل المتابعة. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
