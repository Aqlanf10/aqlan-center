import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getAiSettings, saveAiSettings, toAiSettingsView, validateAiInput, isAiProvider } from "@/lib/ai";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * إعدادات خدمة الذكاء الاصطناعي — مسار المدير وحده.
 *
 * المفتاح لا يخرج من هنا أبدًا: القراءة تعيد بصمة مُقنَّعة، والحفظ يشفّر قبل
 * القاعدة. حتى رسائل الخطأ لا تعيد ما أُرسل.
 */
export async function GET() {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "إعدادات الذكاء الاصطناعي للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  try {
    return jsonNoStore(toAiSettingsView(await getAiSettings()));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل إعدادات الذكاء الاصطناعي." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "إعدادات الذكاء الاصطناعي للمالك وحده.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown;
  try { body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const enabled = source.enabled === true;
  const provider = source.provider;
  if (!isAiProvider(provider)) {
    return NextResponse.json({ message: "المزوّد غير معروف." }, { status: 400 });
  }
  if (typeof source.baseUrl !== "string" || typeof source.model !== "string") {
    return NextResponse.json({ message: "قيم ناقصة أو غير صالحة." }, { status: 400 });
  }
  if (source.apiKey !== undefined && source.apiKey !== null && typeof source.apiKey !== "string") {
    return NextResponse.json({ message: "المفتاح نصّ فقط." }, { status: 400 });
  }

  const apiKey = typeof source.apiKey === "string" ? source.apiKey : undefined;
  const input = { enabled, provider, baseUrl: source.baseUrl, model: source.model, apiKey };

  const problem = validateAiInput(input);
  if (problem) {
    return NextResponse.json({ message: problem }, { status: 400 });
  }

  // تمكين بلا مفتاح: لا مفتاح جديد أُرسل ولا مفتاح محفوظ من قبل — خدمة مفعّلة
  // لا تعرف ماذا تستدعي. تُرفض هنا حيث يُعرف وجود المفتاح المحفوظ.
  if (enabled && !apiKey?.trim()) {
    const existing = await getAiSettings();
    if (!existing.hasKey) {
      return NextResponse.json(
        { message: "لا يمكن تمكين الخدمة قبل إدخال مفتاح." },
        { status: 400 },
      );
    }
  }

  try {
    await saveAiSettings(input, session.username, session.role);
    return jsonNoStore(toAiSettingsView(await getAiSettings()));
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ إعدادات الذكاء الاصطناعي." }, { status: 500 });
  }
}
