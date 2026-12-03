import { invoicePriceQuote } from "@/lib/invoice-price-quote";
import { invoicePricingSettings } from "@/lib/invoice-price-settings-db";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createService, getSettings, listServices, recordAudit } from "@/lib/db";
import { SERVICE_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { parseAmount, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { readForeignPrices } from "@/lib/service-foreign-prices";
import { catalogPricesByCurrency, foreignRatesFromSettings } from "@/lib/service-pricing";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: [
      "finance.invoices.view",
      "finance.invoices.create",
      "finance.payments.collect",
      "finance.patient_balance.view",
      "settings.finance.edit",
    ],
    forbiddenMessage: "لائحة أسعار الخدمات مخفية بحسب إعدادات الصلاحيات.",
  });
  if (!guard.ok) return guard.response;
  const { actor } = guard;
  const includeInactive = new URL(request.url).searchParams.get("all") === "1";
  const canQuoteInvoices = hasAnyLiveCap(actor, [
    "finance.invoices.create",
    "finance.payments.collect",
    "settings.finance.edit",
  ]);
  try {
    const [services, settings, invoiceSettings] = await Promise.all([
      listServices(includeInactive),
      getSettings(),
      canQuoteInvoices ? invoicePricingSettings() : Promise.resolve(null),
    ]);
    // (DAY1) سعر كل خدمة بكل عملة كما ستُسعَّر في الزيارة — الخاص أو المحوَّل بسعر الصرف.
    const rates = foreignRatesFromSettings(settings);
    return NextResponse.json(services.map((service) => ({
      ...service,
      priceIn: catalogPricesByCurrency(service, rates),
      ...(invoiceSettings ? { invoiceQuotes: Object.fromEntries((["YER", "SAR", "USD"] as const).map((currency) => [currency, invoicePriceQuote(service, currency, foreignRatesFromSettings(invoiceSettings))])) } : {}),
    })), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل قائمة الأسعار." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "تعديل الأسعار يتطلب صلاحية تعديل الإعدادات المالية.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الخدمة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  // (TD-05) الأساس دستوري من الكود — دليل الأسعار بعملته الأساسية.
  const base = CLINIC_BASE_CURRENCY;
  const priceMinor = parseAmount(String(source.price ?? ""), base);
  if (priceMinor === null) {
    return NextResponse.json({ message: "اكتب سعرًا صحيحًا." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const category = typeof source.category === "string" && source.category.trim()
    ? source.category.trim().slice(0, 60) : null;

  const foreign = readForeignPrices(source);
  if (!foreign.ok) return NextResponse.json({ message: foreign.message }, { status: 400, headers: NO_STORE_HEADERS });

  try {
    const service = await createService({ name, category, priceMinor, ...foreign.patch });
    // (P1-4) قائمة الأسعار تحكم كل فاتورة: إضافة خدمةٍ بسعرها تُدقَّق.
    await recordAudit({
      action: "service.create",
      entity: "service", entityId: service.id, entityLabel: service.name,
      details: auditSnapshot(service as unknown as Record<string, unknown>, SERVICE_AUDIT_FIELDS),
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(service, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الخدمة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
