import { NextResponse } from "next/server";
import { fillProvisionalServicePrices, listServices, recordAudit } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { provisionalFills } from "@/lib/provisionalPrices";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * ملء الأسعار التخمينية — **للتجربة وحدها، وتُوسَم بذلك في كل موضع تُرى فيه**.
 * (من مستودع الوكيل الآخر، مفهرسة بفئة الخدمة لدليلنا.)
 *
 * **وما سُعّر لا يُمسّ**: من سعّر خدمةً بيده قرّر، وكتابةُ تخمينٍ فوقه تمحو
 * قراره. وتعديلُ السعر بيد المالك لاحقًا يمسح الوسم — لأنّه حينها قرارُه.
 */
export async function POST() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "التسعير التخميني للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  try {
    const services = await listServices(true);
    const fills = provisionalFills(services.map((service) => ({
      id: service.id,
      category: service.category,
      priceConfigured: service.priceConfigured,
      isActive: service.isActive,
    })));
    if (fills.length === 0) {
      return NextResponse.json({
        message: "لا خدمات نشطة بلا سعر تناسب التخميني — كل النشط مسعّر أصلًا.",
      }, { status: 400 });
    }
    const result = await fillProvisionalServicePrices(fills, session.username);
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 400 });
    // (P1-4) الأسعار التقديرية تدخل الفواتير — فمن ملأها ومتى وبأي قيمة يُدقَّق.
    const nameOf = new Map(services.map((service) => [service.id, service.name]));
    await recordAudit({
      action: "service.prices.provisional",
      entity: "service", entityLabel: `${fills.length} خدمة`,
      details: { الأسعار: fills.map((fill) => ({ الخدمة: nameOf.get(fill.id) ?? null, رقم: fill.id, السعر: fill.priceMinor })) },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json({ filled: result.filled });
  } catch {
    return NextResponse.json({ message: "تعذّر ملء الأسعار التخمينية." }, { status: 500 });
  }
}
