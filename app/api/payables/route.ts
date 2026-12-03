import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createPayable, getParty, getSettings, partyBalances, partyNativeBalanceSnapshot, partyStatement, recordAudit } from "@/lib/db";
import { isCurrency, parseAmount, type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { canHandleMoney, canViewMoney } from "@/lib/roles";
import { rateFromSettings } from "@/lib/settings";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const liveAccess = await resolveLiveStaffAccess(session);
  const allowedView = Boolean(
    liveAccess?.isActive &&
      (liveAccess.isOwner ||
        liveAccess.effective["finance.expenses.view"] ||
        liveAccess.effective["finance.clinic_totals.view"]),
  );
  if (!allowedView || !canViewMoney(session.role)) {
    return NextResponse.json(
      { message: "عرض المستحقات والالتزامات غير مصرّح به لحسابك." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const params = new URL(request.url).searchParams;
  const nativeView = params.has("view");
  if (nativeView && (params.getAll("view").length !== 1 || params.get("view") !== "party-balances-v1"
      || [...params.keys()].some((key) => key !== "view"))) {
    return NextResponse.json({ message: "نطاق أرصدة الجهات غير صالح." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  const partyId = Number(params.get("partyId"));

  try {
    if (nativeView) {
      const snapshot = await partyNativeBalanceSnapshot();
      return NextResponse.json({ view: "party-balances-v1", partyIdentities: snapshot.partyIdentities,
        balancesByCurrency: snapshot.balancesByCurrency,
        observedAt: new Date().toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
    }
    // (TD-05) العملة الأساسية دستورية من الكود.
    const baseCurrency = CLINIC_BASE_CURRENCY;

    if (Number.isInteger(partyId) && partyId > 0) {
      const [party, statement] = await Promise.all([getParty(partyId), partyStatement(partyId)]);
      if (!party) {
        return NextResponse.json({ message: "الجهة غير موجودة." }, { status: 404 });
      }
      return NextResponse.json(
        {
          ...statement,
          baseCurrency,
          party: { id: party.id, name: party.name, kind: party.kind, phone: party.phone },
        },
        { headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json({ balances: await partyBalances(), baseCurrency }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المستحقات." }, {
      status: 500, headers: NO_STORE_HEADERS,
    });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const liveAccess = await resolveLiveStaffAccess(session);
  const allowedWrite = Boolean(
    liveAccess?.isActive &&
      (liveAccess.isOwner || liveAccess.effective["finance.expenses.create"]),
  );
  if (!allowedWrite || !canHandleMoney(session.role)) {
    return NextResponse.json(
      { message: "تسجيل الالتزامات المالية غير مصرّح به لحسابك." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const partyId = Number(source.partyId);
  if (!Number.isInteger(partyId) || partyId <= 0) {
    return NextResponse.json({ message: "اختر الجهة." }, { status: 400 });
  }
  const description = typeof source.description === "string" ? source.description.trim() : "";
  if (!description || description.length > 200) {
    return NextResponse.json({ message: "اكتب بيان الالتزام." }, { status: 400 });
  }
  const currency = isCurrency(source.currency) ? source.currency : null;
  if (!currency) return NextResponse.json({ message: "اختر العملة." }, { status: 400 });

  const amountMinor = parseAmount(String(source.amount ?? ""), currency);
  if (amountMinor === null || amountMinor === 0) {
    return NextResponse.json({ message: "اكتب مبلغًا أكبر من صفر." }, { status: 400 });
  }

  const dueDate = typeof source.dueDate === "string" && DATE_PATTERN.test(source.dueDate)
    ? source.dueDate : null;
  const requestedCategory = typeof source.category === "string" && source.category.trim()
    ? source.category.trim().slice(0, 40) : null;

  const settings = await getSettings();
  // (TD-05) الأساس دستوري من الكود — والإعدادات تبقى لأسعار الصرف.
  const base = CLINIC_BASE_CURRENCY;
  const exchangeRate = rateFromSettings(settings, currency, base);
  if (exchangeRate === null) {
    return NextResponse.json({ message: "سعر الصرف غير مضبوط في الإعدادات." }, { status: 409 });
  }

  try {
    const party = await getParty(partyId);
    if (!party) return NextResponse.json({ message: "الجهة غير موجودة." }, { status: 404 });
    // The manual form omits category. Resolve its default from the stored party,
    // while retaining explicit categories and the existing non-lab fallback.
    const category = requestedCategory ?? (party.kind === "lab" ? "lab" : "supplier");
    const payable = await createPayable({
      partyId, category, description, amountMinor, currency,
      baseCurrency: base, exchangeRate, labOrderId: null, dueDate,
      createdBy: session.username,
    });
    if (!payable) return NextResponse.json({ message: "تعذّر حفظ الالتزام." }, { status: 500 });
    /* (P0-2) الالتزام أصل رصيد المورد وحارس سداده — تسجيله يُدقَّق. */
    await recordAudit({
      action: "payable.create",
      entity: "payable", entityId: payable.id, entityLabel: payable.description,
      details: {
        الجهة: payable.partyName, البيان: payable.description, المبلغ: payable.amountMinor,
        العملة: payable.currency, سعر_الصرف: payable.exchangeRate,
        المكافئ: payable.baseAmountMinor, الاستحقاق: payable.dueDate, التصنيف: payable.category,
      },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(payable, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الالتزام. تأكد من الجهة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
