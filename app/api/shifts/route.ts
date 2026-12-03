import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { asPaymentLikes, CLINIC_TIME_ZONE, closeShift, findUserByUsername, getOpenShift, listShiftExpenses, listShiftPayments, listShifts, openShift, recordAudit, shiftDrawerBreakdown } from "@/lib/db";
import { expenseTotals } from "@/lib/expenses";
import { CURRENCIES, formatMoney, parseAmount, shiftTotals, type Currency } from "@/lib/money";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { readReceiptProvenance } from "@/lib/receipt-provenance-db";
import { hasLiveCapability, resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS, redactShiftNotesAndVariance } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });

/** يقرأ ثلاثة مبالغ — واحدًا لكل عملة — ويرفض ما لا يُقرأ رقمًا. */
function readAmounts(source: Record<string, unknown>, key: string): Record<Currency, number> | null {
  const raw = (source[key] ?? {}) as Record<string, unknown>;
  const result: Record<Currency, number> = { YER: 0, SAR: 0, USD: 0 };
  for (const currency of ["YER", "SAR", "USD"] as Currency[]) {
    const value = raw[currency];
    if (value === undefined || value === null || String(value).trim() === "") continue;
    const minor = parseAmount(String(value), currency);
    if (minor === null) return null;
    result[currency] = minor;
  }
  return result;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  const liveAccess = await resolveLiveStaffAccess(session);
  const canReadShifts = Boolean(
    liveAccess &&
    (liveAccess.isOwner || liveAccess.effective["finance.shifts.operate"] || liveAccess.effective["finance.clinic_totals.view"]),
  );
  if (!canReadShifts) {
    if (session.role === "doctor") {
      const user = await findUserByUsername(session.username).catch(() => null);
      if (!user?.permissions?.canViewCashDrawer) {
        return NextResponse.json(
          { message: "الصندوق والورديات مخفية بحسب صلاحيات الطبيب." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
    } else {
      return NextResponse.json({ message: "لا تملك صلاحية عرض وردية الصندوق." }, { status: 403, headers: NO_STORE_HEADERS });
    }
  }
  try {
    const open = await getOpenShift();
    if (session.role === "reception") {
      return NextResponse.json(
        { open: open ? { id: open.id } : null },
        { headers: NO_STORE_HEADERS },
      );
    }
    const [allPayments, allExpenses, drawer, recentShifts] = await Promise.all([
      open ? listShiftPayments(open.id) : Promise.resolve([]),
      open ? listShiftExpenses(open.id) : Promise.resolve([]),
      open ? shiftDrawerBreakdown(open) : Promise.resolve(null),
      listShifts(15),
    ]);

    // Slice 26 (Owner Decision 2026-10-30): gate payments, expenses, and unattributed shift notes/variance
    const isOwner = Boolean(liveAccess?.isOwner);
    const patientScope = liveAccess?.patientScope ?? (session.role === "doctor" ? "own" : "all");
    const canViewPayments = Boolean(
      isOwner ||
      liveAccess?.effective["finance.invoices.view"] ||
      liveAccess?.effective["finance.patient_balance.view"] ||
      (!liveAccess && session.role === "admin"),
    );
    const canViewExpenses = Boolean(
      isOwner ||
      liveAccess?.effective["finance.expenses.view"] ||
      (!liveAccess && session.role === "admin"),
    );

    const visibility = { isOwner, canViewPayments, canViewExpenses, patientScope };
    let visiblePayments = canViewPayments ? allPayments : [];
    if (canViewPayments && !isOwner && patientScope === "none") {
      visiblePayments = [];
    } else if (canViewPayments && !isOwner && patientScope === "own") {
      const checks = await Promise.all(
        allPayments.map(async (p) =>
          p.patientId != null ? await canAccessPatient(session, p.patientId).catch(() => false) : false,
        ),
      );
      visiblePayments = allPayments.filter((_, idx) => checks[idx]);
    }

    const receiptProvenance = canViewPayments
      ? await readReceiptProvenance(visiblePayments.map((payment) => payment.id))
      : undefined;

    const projectedOpen = open
      ? redactShiftNotesAndVariance(open as unknown as Record<string, unknown>, visibility)
      : null;
    const projectedRecent = recentShifts.map((item) =>
      redactShiftNotesAndVariance(item as unknown as Record<string, unknown>, visibility),
    );

    return NextResponse.json(
      {
        clinicTimeZone: CLINIC_TIME_ZONE,
        open: projectedOpen,
        /* (P1-3) الدرج بالقاعدة الواحدة (lib/shift-close.ts): النقد وحده — التحويل
           يُعرض منفصلًا ولا يدخل «المتوقَّع في الدرج». */
        drawer,
        totals: shiftTotals(asPaymentLikes(allPayments)),
        // المصروف يُطرح من المتوقَّع في الصندوق.
        expenseTotals: expenseTotals(allExpenses),
        ...(canViewPayments ? { payments: visiblePayments, receiptProvenance } : {}),
        ...(canViewExpenses ? { expenses: allExpenses } : {}),
        recent: projectedRecent,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الوردية." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!(await hasLiveCapability(session, "finance.shifts.operate"))) {
    return NextResponse.json({ message: "لا تملك صلاحية فتح وردية الصندوق." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const opening = readAmounts(source, "opening");
  if (!opening) return NextResponse.json({ message: "مبلغ افتتاحي غير صحيح." }, { status: 400 });

  try {
    const shift = await openShift({ openedBy: session.username, opening });
    if (!shift) {
      return NextResponse.json(
        { message: "هناك وردية مفتوحة بالفعل. أغلقها أولًا." },
        { status: 409 },
      );
    }
    await recordAudit({
      action: "shift.open", entity: "shift", entityId: shift.id,
      details: { الافتتاحي: shift.opening },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(
      session.role === "reception" ? { id: shift.id } : shift,
      { status: 201, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر فتح الوردية." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!(await hasLiveCapability(session, "finance.shifts.operate"))) {
    return NextResponse.json({ message: "لا تملك صلاحية إقفال وردية الصندوق." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const id = Number(source.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الوردية غير صالح." }, { status: 400 });
  }
  const counted = readAmounts(source, "counted");
  if (!counted) return NextResponse.json({ message: "مبلغ الجرد غير صحيح." }, { status: 400 });

  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;
  const differenceReason = typeof source.differenceReason === "string" && source.differenceReason.trim()
    ? source.differenceReason.trim().slice(0, 300) : null;

  try {
    const result = await closeShift({ id, closedBy: session.username, counted, note, differenceReason });
    if (result.reason === "not_open") {
      return NextResponse.json({ message: "الوردية مغلقة بالفعل أو غير موجودة." }, { status: 409 });
    }
    if (result.reason === "difference_reason_required" && result.difference) {
      if (session.role === "reception") {
        return NextResponse.json(
          {
            message: "الجرد لا يطابق المتوقَّع. راجع العدّ، وإن صحّ فاكتب سبب الفرق لإقفال الوردية.",
            code: "difference_reason_required",
          },
          { status: 409, headers: { "Cache-Control": "private, no-store" } },
        );
      }
      /* (P1-3) الجرد أعمى: الفرق يُكشف بعد إدخال المعدود لا قبله، ولا يُقفَل بلا سبب. */
      const parts = CURRENCIES
        .filter((currency) => result.difference![currency] !== 0)
        .map((currency) => {
          const value = result.difference![currency];
          return `${value < 0 ? "عجز" : "زيادة"} ${formatMoney(Math.abs(value), currency)}`;
        });
      return NextResponse.json(
        {
          message: `الجرد لا يطابق المتوقَّع (${parts.join("، ")}). راجع العدّ، وإن صحّ فاكتب سبب الفرق لإقفال الوردية.`,
          code: "difference_reason_required",
          difference: result.difference,
          expected: result.breakdown?.expected ?? null,
        },
        { status: 409 },
      );
    }
    await recordAudit({
      action: "shift.close", entity: "shift", entityId: id,
      details: {
        المعدود: counted,
        المتوقع: result.breakdown?.expected,
        الفرق: result.difference,
        سبب_الفرق: result.shift?.differenceReason ?? null,
        ملاحظة: note,
      },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(
      session.role === "reception" ? { id } : result.shift,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر إغلاق الوردية." }, { status: 500 });
  }
}

