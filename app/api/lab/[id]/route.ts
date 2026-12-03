import { labClinicalEditProblem, parseLabClinicalSnapshot } from "@/lib/lab-clinical-edit";
import { parseLabShadeSpecification } from "@/lib/lab-shades";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  deleteLabOrder,
  getLabOrderById,
  getSettings,
  labOrderEvents,
  recordAudit,
  setLabOrderDueDate,
  setLabOrderStatus,
  updateLabOrderAccounting,
  updateLabOrderShades,
  updateLabOrderClinical,
} from "@/lib/db";
import { canHandleMoney } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { isCurrency, parseAmount, type Currency, CLINIC_BASE_CURRENCY } from "@/lib/money";
import { rateFromSettings } from "@/lib/settings";
import type { LabOrderStatus } from "@/lib/lab";
import { isLabAccountingRate } from "@/lib/lab-accounting-edit";
import { canAccessPatient } from "@/lib/patient-access";
import { hasLiveCapability, resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS, omitKeys, stripLabEventFinancials } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const LAB_FINANCIAL_KEYS = [
  "costMinor",
  "costCurrency",
  "exchangeRate",
  "costBaseMinor",
  "baseAmountMinor",
  "payableId",
  "expenseCategoryId",
  "expenseAccountCode",
  "payableAccountCode",
  "isPosted",
] as const;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/* المختبرات السنية V2: في طور التصنيع والإعادة حالتان كاملتان — بلا `needed`
 * (يولّده توقيع الزيارة وحده) ولا قفزات إلى الوراء. */
const STATUSES: LabOrderStatus[] = [
  "needed", "sent", "in_progress", "received", "delivered", "remake", "cancelled",
];

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم العمل غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const liveAccess = await resolveLiveStaffAccess(session);
  if (!liveAccess || !liveAccess.isActive) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  const canViewCost = liveAccess.isOwner || liveAccess.effective["lab.pricing.view"];
  const projectOrder = <T extends Record<string, unknown>>(order: T) =>
    canViewCost ? order : omitKeys(order, LAB_FINANCIAL_KEYS as unknown as (keyof T)[]);

  const isAccountingAction =
    source.action === "update_accounting" || source.action === "post" || source.action === "unpost";
  const isCancelStatus = source.status === "cancelled";
  // Owner Decision 6616155745: delivery/receive/placement requires lab.orders.edit;
  // cancellation requires independent lab.orders.cancel.
  if (
    source.action !== "events" &&
    !isAccountingAction &&
    !isCancelStatus &&
    !liveAccess.effective["lab.orders.edit"]
  ) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تعديل أوامر المختبر." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  try {
    if (source.action === "update_clinical") {
      if (!["admin", "doctor", "reception"].includes(session.role)) return NextResponse.json({ message: "غير مصرح بتصحيح الإرسالية." }, { status: 403 });
      const clinical = parseLabClinicalSnapshot(source.clinical);
      const expectedClinical = parseLabClinicalSnapshot(source.expectedClinical);
      if (!clinical || !expectedClinical) return NextResponse.json({ message: "بيانات الإرسالية أو نسختها السابقة غير صالحة." }, { status: 400 });
      const problem = labClinicalEditProblem(clinical, expectedClinical);
      if (problem) return NextResponse.json({ message: problem }, { status: 400 });
      const result = await updateLabOrderClinical(id, { clinical, expectedClinical, session });
      if (result === "forbidden") return NextResponse.json({ message: "غير مصرح لهذا المريض أو الطبيب." }, { status: 403 });
      if (result === "not_found") return NextResponse.json({ message: "الإرسالية غير موجودة." }, { status: 404 });
      if (result === "invalid") return NextResponse.json({ message: "بيانات الطبيب أو المعمل أو الأسنان غير صالحة؛ أعد مراجعتها." }, { status: 400 });
      if (result === "financial_doctor_locked") return NextResponse.json({ message: "تغيير الطبيب قد يعيد توزيع العمولة التاريخية؛ لهذه الإرسالية أثر مالي أو فاتورة مرتبطة ويحتاج تصحيح الطبيب مراجعة مالية مستقلة." }, { status: 409 });
      if (result === "financial_lab_locked") return NextResponse.json({ message: "للإرسالية تكلفة أو التزام مالي؛ تغيير المعمل يحتاج مراجعة الربط المالي أولًا ولا يُنفّذ من التصحيح السريري." }, { status: 409 });
      if (result === "conflict") return NextResponse.json({ message: "تغيّرت الإرسالية منذ فتحها؛ أغلق النافذة وأعد تحميلها قبل التصحيح." }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    if (source.action === "update_shade") {
      if (!["admin", "doctor", "reception"].includes(session.role)) return NextResponse.json({ message: "غير مصرح بتعديل ألوان المعمل." }, { status: 403 });
      const next = parseLabShadeSpecification(source.shadeSpecification);
      const expected = parseLabShadeSpecification(source.expectedShadeSpecification);
      if (!next.ok || !expected.ok) return NextResponse.json({ message: "مواصفات الألوان أو نسختها السابقة غير صالحة." }, { status: 400 });
      const result = await updateLabOrderShades(id, { shadeSpecification: next.value, expectedShadeSpecification: expected.value, session });
      if (result === "forbidden") return NextResponse.json({ message: "غير مصرح لهذا المريض." }, { status: 403 });
      if (result === "not_found") return NextResponse.json({ message: "الإرسالية غير موجودة." }, { status: 404 });
      if (result === "invalid") return NextResponse.json({ message: "الألوان تخص أسنانًا غير موجودة في الإرسالية؛ راجع الاختيار." }, { status: 400 });
      if (result === "conflict") return NextResponse.json({ message: "تغيّرت الألوان منذ فتح الإرسالية؛ أعد تحميلها قبل التعديل." }, { status: 409 });
      return NextResponse.json({ ok: true, shadeSpecification: next.value });
    }

    /* سجل أحداث الطلب (المختبرات V2 + المراجعة #527: حجب المال عن غير المخوّل). */
    if (source.action === "events") {
      if (!liveAccess.isOwner && !liveAccess.effective["lab.orders.view"]) {
        return NextResponse.json({ message: "لا تملك صلاحية عرض سجل أوامر المختبر." }, { status: 403, headers: NO_STORE_HEADERS });
      }
      const order = await getLabOrderById(id);
      if (!order) {
        return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      if (
        !liveAccess.isOwner &&
        (liveAccess.patientScope === "none" ||
          (liveAccess.patientScope === "own" && !(await canAccessPatient(session, order.patientId).catch(() => false))))
      ) {
        return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const rawEvents = await labOrderEvents(id);
      const events = canViewCost
        ? rawEvents
        : stripLabEventFinancials(rawEvents as unknown as Record<string, unknown>[]);
      return NextResponse.json({ events }, { headers: NO_STORE_HEADERS });
    }

    /* إجراءات الربط المحاسبي والترحيل النهائي (الشريحة 71): بصلاحية المصروفات/المالية والمبالغ في الرد لحامل رؤية التكلفة فقط. */
    if (source.action === "update_accounting" || source.action === "post" || source.action === "unpost") {
      const canManageAccounting =
        liveAccess.isOwner ||
        liveAccess.effective["finance.expenses.create"] ||
        liveAccess.effective["finance.clinic_totals.view"] ||
        (canHandleMoney(session.role) && liveAccess.overrides["finance.expenses.create"] !== false);
      if (!canManageAccounting) {
        return NextResponse.json(
          { message: "الربط والترحيل المحاسبي يتطلب صلاحية المصروفات أو المالية." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
      const isPosted =
        source.action === "post"
          ? true
          : source.action === "unpost"
            ? false
            : source.isPosted !== undefined
              ? Boolean(source.isPosted)
              : undefined;

      const expenseCategoryIdRaw = Number(source.expenseCategoryId);
      const expenseCategoryId =
        Number.isInteger(expenseCategoryIdRaw) && expenseCategoryIdRaw > 0
          ? expenseCategoryIdRaw
          : source.expenseCategoryId === null
            ? null
            : undefined;

      const expenseAccountCode =
        typeof source.expenseAccountCode === "string" && source.expenseAccountCode.trim()
          ? source.expenseAccountCode.trim().slice(0, 10)
          : undefined;

      const payableAccountCode =
        typeof source.payableAccountCode === "string" && source.payableAccountCode.trim()
          ? source.payableAccountCode.trim().slice(0, 10)
          : undefined;

      let costMinor: number | null | undefined = undefined;
      let costCurrency: Currency | undefined = undefined;
      let exchangeRate: number | undefined = undefined;
      if (source.cost !== undefined && String(source.cost).trim() !== "") {
        const curr = typeof source.costCurrency === "string" ? source.costCurrency : "YER";
        costCurrency = isCurrency(curr) ? curr : "YER";
        costMinor = parseAmount(String(source.cost), costCurrency);
        if (costMinor === null || costMinor < 0) {
          return NextResponse.json({ message: "اكتب تكلفة صحيحة أو اتركها فارغة." }, { status: 400 });
        }
        // سعر الصرف من الإعدادات عند تغيّر التكلفة بعملة أجنبية — لا سعرَ افتراضيًّا.
        const settings = await getSettings();
        // (TD-05) الأساس دستوري من الكود — والإعدادات لأسعار الصرف.
        const baseCurrency: Currency = CLINIC_BASE_CURRENCY;
        const rate = costCurrency === baseCurrency ? 1 : rateFromSettings(settings, costCurrency, baseCurrency);
        exchangeRate = rate != null && rate > 0 ? rate : undefined;
        // Optional UI quote fence; unchanged-money requests omit all these fields.
        // The server still owns the current rate and the existing writer owns money.
        if (source.expectedExchangeRate !== undefined) {
          if (!isLabAccountingRate(source.expectedExchangeRate)) {
            return NextResponse.json({ code: "lab_accounting_rate_invalid", message: "سعر معاينة غير صالح. أعد تحميل المعاينة." }, { status: 400 });
          }
          if (!isLabAccountingRate(exchangeRate) || source.expectedExchangeRate !== exchangeRate) {
            return NextResponse.json({ code: "lab_accounting_rate_changed", message: "تغيّر سعر الصرف أو تعذّر التحقق منه. حدّث المعاينة وراجعها قبل الحفظ." }, { status: 409 });
          }
        }
      } else if (source.cost === null || source.cost === "") {
        costMinor = null;
      }

      const updated = await updateLabOrderAccounting(id, {
        expenseCategoryId,
        expenseAccountCode,
        payableAccountCode,
        isPosted,
        costMinor,
        costCurrency,
        exchangeRate,
        actor: session.username,
        actorRole: session.role,
      });

      if (!updated) {
        return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      return NextResponse.json(projectOrder(updated as unknown as Record<string, unknown>), { headers: NO_STORE_HEADERS });
    }

    if (typeof source.dueDate === "string") {
      if (!DATE_PATTERN.test(source.dueDate)) {
        return NextResponse.json({ message: "تاريخ غير صالح." }, { status: 400 });
      }
      const updated = await setLabOrderDueDate(id, source.dueDate);
      if (!updated) {
        return NextResponse.json(
          { message: "لا يمكن تأجيل عمل وصل أو أُلغي." },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }
      return NextResponse.json(projectOrder(updated as unknown as Record<string, unknown>), { headers: NO_STORE_HEADERS });
    }

    const status = typeof source.status === "string" ? source.status : "";
    if (!STATUSES.includes(status as LabOrderStatus)) {
      return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const existing = await getLabOrderById(id);
    if (existing && !liveAccess.isOwner) {
      if (
        liveAccess.patientScope === "none" ||
        (liveAccess.patientScope === "own" && !(await canAccessPatient(session, existing.patientId).catch(() => false)))
      ) {
        return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
      }
    }
    /* قرار المالك 6616155745: الإلغاء بصلاحية مستقلة (`lab.orders.cancel`) منفصلة عن التحديث/الاستلام/التركيب (`lab.orders.edit`). */
    if (status === "cancelled") {
      const canCancel = liveAccess.isOwner || liveAccess.effective["lab.orders.cancel"];
      if (!canCancel && (!existing || existing.status !== "needed" || !liveAccess.effective["lab.orders.edit"])) {
        return NextResponse.json(
          { message: "إلغاء إرسالية المختبر يتطلب صلاحية إلغاء أوامر المختبر المستقلة." },
          { status: 403, headers: NO_STORE_HEADERS },
        );
      }
    }
    const updated = await setLabOrderStatus(id, status as LabOrderStatus, {
      actor: session.username,
      actorRole: session.role,
      notes: typeof source.note === "string" && source.note.trim() ? source.note.trim().slice(0, 300) : null,
    });
    if (!updated) {
      // الرفض هنا يعني أن جهازًا آخر سبقنا، أو أن الانتقال غير منطقي (مركَّب ثم مُرسَل).
      return NextResponse.json(
        { message: "حالة العمل تغيّرت من جهاز آخر. حدّثت القائمة — راجعها." },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }
    if (status === "cancelled") {
      await recordAudit({
        action: "lab_order.cancel",
        entity: "lab_order",
        entityId: id,
        entityLabel: `${updated.patientName} — ${updated.workType}`,
        details: {
          labName: updated.labName,
          teeth: updated.toothNumbers ?? null,
          costMinor: updated.costMinor ?? null,
          costCurrency: updated.costCurrency ?? null,
          note: typeof source.note === "string" ? source.note.slice(0, 300) : null,
        },
        actor: session.username,
        actorRole: session.role,
      });
    }
    return NextResponse.json(projectOrder(updated as unknown as Record<string, unknown>), { headers: NO_STORE_HEADERS });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "lab_order_accounting_price_invalid") return NextResponse.json({ code, message: "التكلفة المعدّلة يجب أن تكون مبلغًا موجبًا؛ لا يمكن مسح الالتزام المالي من هذا الإجراء." }, { status: 400 });
    const accountingConflicts: Record<string, string> = {
      lab_order_accounting_settled: "للإرسالية أثر سداد؛ لا يمكن تغيير بياناتها المالية. راجع التسوية المحاسبية دون تعديل المدفوعات السابقة.",
      lab_order_accounting_period_locked: "الفترة المالية للإرسالية مقفلة؛ لا يمكن تعديل بياناتها المالية.",
      lab_order_accounting_busy: "تُحدّث بيانات الإرسالية أو سدادها الآن؛ أعد تحميلها ثم حاول مجددًا.",
      lab_order_accounting_link_invalid: "ربط الالتزام المالي للإرسالية غير متسق؛ راجعه قبل التعديل.",
    };
    if (accountingConflicts[code]) return NextResponse.json({ code, message: accountingConflicts[code] }, { status: 409 });
    return NextResponse.json({ message: "تعذّر تنفيذ الإجراء. أعد المحاولة." }, { status: 500 });
  }
}

/* حذف أمر مختبر نهائيًا — المدير وحده، والالتزام المسدَّد يمنعه (يُلغى سريريًا
 * بدله). الإلغاء للموقف الطبيعي، والحذف للسجل الخاطئ الذي لا مكان له أصلًا. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!(await hasLiveCapability(session, "lab.orders.cancel"))) {
    return NextResponse.json({ message: "لا تملك صلاحية حذف أو إلغاء أوامر المختبر." }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم العمل غير صالح." }, { status: 400 });
  }

  let reason: string | null = null;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    const source = (body ?? {}) as Record<string, unknown>;
    if (typeof source.reason === "string" && source.reason.trim()) {
      reason = source.reason.trim().slice(0, 300);
    }
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    /* جسمٌ غير مقروء: يُعامل كغياب السبب — فيُرفض أدناه. */
  }
  /* (FIA-3) سبب الحذف النهائي إلزامي — الإلغاء الطبيعي ليس حذفًا. */
  if (!reason || reason.length < 3) {
    return NextResponse.json({ message: "اكتب سبب الحذف النهائي — يُسجَّل في التدقيق. (للإلغاء الطبيعي استعمل «إلغاء» لا الحذف.)" }, { status: 400 });
  }

  try {
    const result = await deleteLabOrder(id, {
      actor: session.username,
      actorRole: session.role,
      reason,
    });
    if (!result.ok) {
      if (result.reason === "reason_required") {
        return NextResponse.json({ message: "اكتب سبب الحذف النهائي — يُسجَّل في التدقيق." }, { status: 400 });
      }
      if (result.reason === "settled") {
        return NextResponse.json(
          { message: "التزام هذا العمل مسدَّد بسند صرف — ألغِه سريريًا بدل حذفه ليبقى الأثر المالي." },
          { status: 409 },
        );
      }
      return NextResponse.json({ message: "أمر المختبر غير موجود." }, { status: 404 });
    }
    return NextResponse.json({ message: "حُذف أمر المختبر وسُجِّل في التدقيق." });
  } catch {
    return NextResponse.json({ message: "تعذّر حذف أمر المختبر. أعد المحاولة." }, { status: 500 });
  }
}
