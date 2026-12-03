import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createAppointmentService, getSettings, listAppointmentServices } from "@/lib/db";
import { chairCount } from "@/lib/settings";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { readServiceInput } from "@/lib/appointment-service-input";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * كتالوج خدمات المواعيد — سجلّاتٌ يملكها المالك، لا مصفوفةٌ في الشيفرة.
 *
 * القراءة لكل جلسة: الاستقبال تحتاج القائمة لتحجز، والطبيب يراها في جدوله.
 * والكتابة للمدير وحده: مدّةُ الخدمة وفواصلها مدخلاتُ محرّك السعة، فمن يغيّرها
 * يغيّر كم مريضًا يستقبل المركز في اليوم.
 */
export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.view", "appointments.view", "appointments.create"],
  });
  if (!gate.ok) return gate.response;
  /* المعطَّلة تُطلب صراحةً: شاشة الحجز لا تريدها، وشاشة الإعدادات تريدها —
     فالمعطَّلة لا تُحذف بل تبقى ليقرأ التاريخُ ما حُجز بها. */
  const includeInactive = new URL(request.url).searchParams.get("includeInactive") === "1";
  try {
    /* عدد الكراسي يُعاد مع الخدمات: نموذج الحجز يحتاج الاثنين معًا، وقراءة
       الإعدادات كاملةً تتطلّب صلاحيةً لا يملكها الاستقبال — ولا داعي أن يملكها
       ليعرف كم كرسيًّا في المركز. ولا رقمَ ثابتًا في الشاشة. */
    const [services, settings] = await Promise.all([
      listAppointmentServices({ includeInactive }), getSettings(),
    ]);
    return jsonNoStore({ services, chairs: chairCount(settings) });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الخدمات." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.operational.edit"],
    forbiddenMessage: "إدارة خدمات المواعيد لصاحب صلاحية الإعدادات التشغيلية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody<Record<string, unknown>>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const parsed = readServiceInput(body);
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400 });

  try {
    const result = await createAppointmentService(parsed.input, {
      actor: session.username, actorRole: session.role,
    });
    return result.ok
      ? jsonNoStore(result.service, 201)
      : jsonNoStore({ message: result.message }, 400);
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الخدمة. أعد المحاولة." }, { status: 500 });
  }
}
