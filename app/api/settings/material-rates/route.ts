import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getSettings, listMaterialRates, setMaterialRate } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { parseRateBp } from "@/lib/materialRate";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * نسب إهلاك المواد لكل تخصص — قراءة للجميع، كتابةٌ للمدير وحده.
 * (من مستودع الوكيل الآخر.)
 *
 * والقراءة عامة للجلسات لأن النسبة يقرؤها الطبيب في تقرير عمولته — فلا تُدار
 * شاشة العمولات من مديرٍ وحده. أمّا الكتابة فهي قرارُ مالٍ يخصم من عمولات
 * الأطباء، فلا تُكتب إلا بيد المالك.
 */
export async function GET() {
  const gate = await requireLiveGovernanceAccess({
    anyOf: [
      "settings.finance.edit",
      "inventory.value.view",
      "reports.financial.view",
      "finance.commissions.view_all",
      "finance.commissions.view_own",
    ],
    forbiddenMessage: "نسب إهلاك المواد محصورة بأصحاب الصلاحية المالية أو العمولات.",
  });
  if (!gate.ok) return gate.response;
  try {
    const settings = await getSettings();
    return jsonNoStore({
      rates: await listMaterialRates(),
      applied: settings["finance.commission_material_rate"] === "on",
    });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل النسب." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "تعديل نسب إهلاك المواد لصاحب صلاحية الإعدادات المالية.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: Record<string, unknown>;
  try { body = (await readJsonBody<Record<string, unknown>>(request, SETTINGS_BODY_LIMIT_BYTES)); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const category = typeof body.category === "string" ? body.category : "";
  /* rateBp: رقم النقاط مباشرةً، أو `null` للمحو. والنصوص بالنسبة المئوية
     (كما تكتبها الشاشة) تُمرَّر في `rate` وتُحلّ بالنقاط هنا. */
  const rawRate = body.rateBp === null ? null : (body.rateBp ?? body.rate);
  const rateBp = rawRate === null ? null : parseRateBp(rawRate);
  if (rateBp === null && rawRate !== null) {
    return NextResponse.json({
      message: "نسبة غير صالحة — اكتبها بالمئة (7.5 مثلًا) وبين صفر ومئة.",
    }, { status: 400 });
  }

  try {
    const result = await setMaterialRate({ category, rateBp, actor: session.username });
    if (!result.ok) return jsonNoStore({ message: result.message }, 400);
    return jsonNoStore({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ النسبة." }, { status: 500 });
  }
}
