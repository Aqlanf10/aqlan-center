import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { listDisplayAnnouncements, recordAudit, reorderDisplayAnnouncements } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { parseAnnouncementReorder } from "@/lib/waiting-room";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * إعادة ترتيب الإعلانات — القائمة كاملة بترتيبها الجديد.
 *
 * السحب والإفلات في الواجهة يبني القائمة كلها بالترتيب الجديد ويرسلها
 * دفعةً واحدة: أرقام الترتيب تُعاد كتابتها متتالية فلا تتشابك أبدًا. والقائمة
 * الناقصة عن الجدول (أضاف زميلٌ إعلانًا في نافذة أخرى) تُرفض فتُعاد الواجهة
 * إلى الحقيقة — لا يُدفن إعلانٌ جديدٌ في ترتيبٍ لم يُسأل عنه.
 */
export async function PATCH(request: Request) {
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
  const source = (body ?? {}) as { ids?: unknown };
  const ids = parseAnnouncementReorder(source.ids);
  if (ids === null) {
    return NextResponse.json(
      { message: "قائمة الترتيب غير صالحة — أرقام الإعلانات كاملةً بلا تكرار." },
      { status: 400 },
    );
  }

  try {
    await reorderDisplayAnnouncements(ids);
    const announcements = await listDisplayAnnouncements();
    await recordAudit({
      action: "display.announcement.reorder",
      entity: "display_announcement",
      details: { العدد: ids.length },
      actor: session.username,
      actorRole: session.role,
    });
    return jsonNoStore({ announcements });
  } catch (error) {
    if (error instanceof Error && error.message === "ANNOUNCEMENTS_REORDER_INCOMPLETE") {
      return NextResponse.json(
        { message: "قائمة الترتيب لم تعد مطابقة — أعد تحميل الصفحة وأعد المحاولة." },
        { status: 409 },
      );
    }
    return NextResponse.json({ message: "تعذّر حفظ الترتيب. أعد المحاولة." }, { status: 500 });
  }
}
