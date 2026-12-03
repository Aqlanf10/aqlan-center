import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { testAiConnection } from "@/lib/ai";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * اختبار اتصال حقيقي بمزوّد الذكاء الاصطناعي.
 *
 * يقبل مفتاحًا جديدًا لم يُحفظ بعد — لكي يجرب المالك المفتاح **قبل** حفظه،
 * فلا يُخزَّن مفتاح خاطئ ليكتشف أنه خاطئ في يوم تشغيل لاحق. النتيجة تُثبَّت
 * في الإعدادات وتُسجَّل في التدقيق بلا أي قيمة حسّاسة.
 */
export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "اختبار الاتصال للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown = null;
  try { body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    body = {}; // بلا جسم = اختبار بالمفتاح المحفوظ — مسار مشروع تمامًا.
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const apiKey = typeof source.apiKey === "string" ? source.apiKey : undefined;

  try {
    const outcome = await testAiConnection({ apiKey }, session.username, session.role);
    return jsonNoStore(outcome);
  } catch {
    return NextResponse.json(
      { ok: false, message: "تعذّر تنفيذ الاختبار — تحقق من الإعدادات والاتصال." },
      { status: 500 },
    );
  }
}
