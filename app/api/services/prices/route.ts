import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { listServices, priceServiceBatch, recordAudit } from "@/lib/db";
import { parseAmount, type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { readPriceBatch } from "@/lib/servicePricing";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * تسعير الأعمال دفعةً واحدة — **الخطوة التي تفصل المركز عن بدء التشغيل**.
 * (من مستودع الوكيل الآخر.)
 *
 * تسعيرُها واحدةً واحدةً حفظٌ وذهابٌ وإياب، ومن يبدأ ذلك يقف في المنتصف فيبقى
 * نصف الدليل مسعّرًا ونصفه لا — وهي أسوأ حالٍ من الاثنتين. فالدفعة كلُّها أو
 * لا شيء منها: رقمٌ خاطئ في سطرٍ واحد يردّها كلَّها باسم صاحبه.
 */
export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "تسعير الدليل للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const entries = (body as Record<string, unknown>)?.entries;
  if (!Array.isArray(entries)) {
    return jsonNoStore({ message: "لا أسعار في الطلب." }, 400);
  }

  // (TD-05) العملة الأساسية دستورية من الكود — لا إعدادٌ يبدّلها.
  const base: Currency = CLINIC_BASE_CURRENCY;
  const services = await listServices(true);
  const nameOf = (id: number) => services.find((service) => service.id === id)?.name ?? null;

  const batch = readPriceBatch(
    entries,
    (input) => parseAmount(input, base),
    nameOf,
  );
  if (!batch.ok) {
    return jsonNoStore({ message: batch.message }, 400);
  }
  try {
    const result = await priceServiceBatch(batch.prices, session.username);
    if (!result.ok) return jsonNoStore({ message: result.message }, 400);
    // (P1-4) الدفعة سطرُ تدقيقٍ واحد يحمل كل سعرٍ قبل وبعد.
    const priceOf = new Map(services.map((service) => [service.id, service.priceMinor]));
    await recordAudit({
      action: "service.prices.batch",
      entity: "service", entityLabel: `${batch.prices.length} خدمة`,
      details: {
        الأسعار: batch.prices.map((price) => ({
          الخدمة: nameOf(price.id), رقم: price.id, قبل: priceOf.get(price.id) ?? null, بعد: price.priceMinor,
        })),
      },
      actor: session.username, actorRole: session.role,
    });
    return jsonNoStore({ updated: result.updated });
  } catch {
    return jsonNoStore({ message: "تعذّر حفظ الدفعة." }, 500);
  }
}
