import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createLaboratory, listLaboratories, recordAudit } from "@/lib/db";
import { isCurrency, type Currency } from "@/lib/money";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { toWhatsAppNumber } from "@/lib/reminders";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["lab.orders.view", "lab.orders.create", "lab.pricing.view"],
    forbiddenMessage: "عرض بيانات المختبرات غير متاح لصلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  try {
    const laboratories = await listLaboratories();
    return jsonNoStore({ laboratories });
  } catch (error) {
    console.error("Failed to list laboratories:", error);
    return jsonNoStore({ message: "تعذّر تحميل بيانات المختبرات." }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["lab.pricing.edit", "settings.operational.edit"],
    forbiddenMessage: "إدارة المختبرات للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return jsonNoStore({ message: "يرجى كتابة اسم المختبر (أقل من 120 حرف)." }, 400);
  }

  const phone = typeof source.phone === "string" && source.phone.trim()
    ? source.phone.trim().slice(0, 40)
    : null;

  let whatsapp: string | null = null;
  if (typeof source.whatsapp === "string" && source.whatsapp.trim()) {
    whatsapp = toWhatsAppNumber(source.whatsapp) ?? source.whatsapp.trim().slice(0, 40);
  }

  const address = typeof source.address === "string" && source.address.trim()
    ? source.address.trim().slice(0, 200)
    : null;

  const contactPerson = typeof source.contactPerson === "string" && source.contactPerson.trim()
    ? source.contactPerson.trim().slice(0, 100)
    : null;

  const currencyRaw = typeof source.currency === "string" ? source.currency.trim().toUpperCase() : "YER";
  const currency: Currency = isCurrency(currencyRaw) ? currencyRaw : "YER";

  const deliveryDaysRaw = Number(source.deliveryDays ?? 7);
  const deliveryDays = Number.isInteger(deliveryDaysRaw) && deliveryDaysRaw > 0 && deliveryDaysRaw <= 365
    ? deliveryDaysRaw
    : 7;

  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300)
    : null;

  const isActive = source.isActive !== false;

  const expenseAccountCode = typeof source.expenseAccountCode === "string" && source.expenseAccountCode.trim()
    ? source.expenseAccountCode.trim().slice(0, 20)
    : "5101";

  const payableAccountCode = typeof source.payableAccountCode === "string" && source.payableAccountCode.trim()
    ? source.payableAccountCode.trim().slice(0, 20)
    : "2101";

  const autoPostJournal = source.autoPostJournal !== false;

  const customAccountName = typeof source.customAccountName === "string" && source.customAccountName.trim()
    ? source.customAccountName.trim().slice(0, 120)
    : null;

  try {
    const lab = await createLaboratory({
      name,
      phone,
      whatsapp,
      address,
      contactPerson,
      currency,
      deliveryDays,
      note,
      isActive,
      expenseAccountCode,
      payableAccountCode,
      autoPostJournal,
      customAccountName,
    });

    await recordAudit({
      action: "settings.update",
      actor: session.username,
      details: {
        entity: "laboratory",
        name,
        currency,
        deliveryDays,
        message: `إضافة مختبر جديد: ${name} (العملة: ${currency}، مدة التسليم: ${deliveryDays} أيام)`,
      },
    });

    return NextResponse.json(lab, { status: 201 });
  } catch (error) {
    console.error("Failed to create laboratory:", error);
    return NextResponse.json({ message: "تعذّر حفظ بيانات المختبر." }, { status: 500 });
  }
}
