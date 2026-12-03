import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  createDisplayAnnouncement,
  ensureDisplayAnnouncementsMigrated,
  listDisplayAnnouncements,
  recordAudit,
} from "@/lib/db";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { validateAnnouncementInput } from "@/lib/waiting-room";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * إعلانات شاشة الصالة — القائمة والإضافة.
 *
 * القراءة لكل من يملك جلسة (الشاشة تحرّكها الإدارة والاستقبال معًا في عيادةٍ
 * صغيرة)، والكتابة للمدير وحده: الإعلان كلمةٌ تُقال لكل من في الصالة، وليس
 * لكل من يعرف كلمة السر أن يقولها. نفس حدود إعدادات النظام كلها.
 */
export async function GET() {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.view", "appointments.view", "visits.view"],
  });
  if (!gate.ok) return gate.response;
  const { session, actor } = gate;

  try {
    if (hasAnyLiveCap(actor, ["settings.operational.edit"])) {
      await ensureDisplayAnnouncementsMigrated({ username: session.username, role: session.role });
    }
    return jsonNoStore({ announcements: await listDisplayAnnouncements() });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الإعلانات." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.operational.edit"],
    forbiddenMessage: "إدارة إعلانات الشاشة لصاحب صلاحية الإعدادات التشغيلية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as { title?: unknown; body?: unknown; isActive?: unknown };

  const verdict = validateAnnouncementInput(source);
  if (!verdict.ok) {
    return NextResponse.json({ message: verdict.message }, { status: 400 });
  }
  const isActive = source.isActive === undefined ? true : source.isActive === true;

  try {
    const announcement = await createDisplayAnnouncement({
      title: verdict.value.title,
      body: verdict.value.body,
      isActive,
      actor: session.username,
    });
    await recordAudit({
      action: "display.announcement.create",
      entity: "display_announcement",
      entityId: announcement.id,
      entityLabel: announcement.title,
      details: { العنوان: announcement.title },
      actor: session.username,
      actorRole: session.role,
    });
    return jsonNoStore({ announcement }, 201);
  } catch (error) {
    if (error instanceof Error && error.message === "ANNOUNCEMENTS_LIMIT") {
      return NextResponse.json(
        { message: "بلغت السقف الوقائي للإعلانات — راجع القائمة وحذف ما لا يُعرض." },
        { status: 400 },
      );
    }
    return NextResponse.json({ message: "تعذّر إضافة الإعلان. أعد المحاولة." }, { status: 500 });
  }
}
