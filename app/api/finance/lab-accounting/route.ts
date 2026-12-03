import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  listLabAccountingMappings,
  updateLabAccountingMapping,
  batchUpdateLabAccountingMappings,
  recordAudit,
  getLaboratory,
} from "@/lib/db";
import {
  STANDARD_LAB_EXPENSE_ACCOUNTS,
  STANDARD_LAB_PAYABLE_ACCOUNTS,
  getAccountName,
} from "@/lib/accounting";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["reports.financial.view", "finance.clinic_totals.view"],
    forbiddenMessage: "حسابات المختبرات للإدارة والمحاسبة فقط.",
  });
  if (!guard.ok) return guard.response;

  try {
    const mappings = await listLabAccountingMappings();

    const summary = {
      totalLabs: mappings.length,
      activeLabs: mappings.filter((m) => m.isActive).length,
      totalOwedMinor: mappings.reduce((sum, m) => sum + m.totalOwedMinor, 0),
      totalPaidMinor: mappings.reduce((sum, m) => sum + m.totalPaidMinor, 0),
      totalDueMinor: mappings.reduce((sum, m) => sum + m.dueMinor, 0),
      activeOrdersTotal: mappings.reduce((sum, m) => sum + m.activeOrdersCount, 0),
      customMappedCount: mappings.filter(
        (m) => m.expenseAccountCode !== "5101" || m.payableAccountCode !== "2101",
      ).length,
    };

    return jsonNoStore({
      mappings,
      standardExpenseAccounts: STANDARD_LAB_EXPENSE_ACCOUNTS,
      standardPayableAccounts: STANDARD_LAB_PAYABLE_ACCOUNTS,
      summary,
    });
  } catch (error) {
    console.error("Failed to load lab accounting mappings:", error);
    return jsonNoStore(
      { message: "تعذّر تحميل إعدادات الحسابات للمختبرات." },
      500,
    );
  }
}

export async function PATCH(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: "تعديل شجرة الحسابات والربط المالي للمدير وحده.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const source = (body ?? {}) as Record<string, unknown>;

  // دعم التحديث الجماعي (Batch update)
  if (Array.isArray(source.updates)) {
    const updates = source.updates.map((u: Record<string, unknown>) => ({
      id: Number(u.id),
      expenseAccountCode: typeof u.expenseAccountCode === "string" ? u.expenseAccountCode.trim() : undefined,
      payableAccountCode: typeof u.payableAccountCode === "string" ? u.payableAccountCode.trim() : undefined,
      autoPostJournal: typeof u.autoPostJournal === "boolean" ? u.autoPostJournal : undefined,
      customAccountName: typeof u.customAccountName === "string" ? u.customAccountName.trim() : (u.customAccountName === null ? null : undefined),
    })).filter((u) => Number.isInteger(u.id) && u.id > 0);

    if (updates.length === 0) {
      return NextResponse.json({ message: "لا توجد تعديلات صالحة للتطبيق." }, { status: 400 });
    }

    try {
      const result = await batchUpdateLabAccountingMappings(updates);

      await recordAudit({
        action: "settings.update",
        actor: session.username,
        details: {
          entity: "lab_accounting_mappings",
          count: result.updatedCount,
          message: `تحديث جماعي لربط الحسابات لعدد ${result.updatedCount} مختبر`,
        },
      });

      const refreshed = await listLabAccountingMappings();
      return NextResponse.json({ ok: true, updatedCount: result.updatedCount, mappings: refreshed });
    } catch (error) {
      console.error("Failed to batch update lab accounting:", error);
      return NextResponse.json({ message: "تعذّر حفظ التحديثات الجماعية." }, { status: 500 });
    }
  }

  // تحديث مختبر واحد
  const id = Number(source.id);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "معرّف المختبر غير صالح." }, { status: 400 });
  }

  const expenseCode = typeof source.expenseAccountCode === "string" ? source.expenseAccountCode.trim() : undefined;
  const payableCode = typeof source.payableAccountCode === "string" ? source.payableAccountCode.trim() : undefined;
  const autoPost = typeof source.autoPostJournal === "boolean" ? source.autoPostJournal : undefined;
  const customName = typeof source.customAccountName === "string"
    ? source.customAccountName.trim()
    : source.customAccountName === null
    ? null
    : undefined;

  try {
    const lab = await getLaboratory(id);
    if (!lab) {
      return NextResponse.json({ message: "المختبر غير موجود." }, { status: 404 });
    }

    const success = await updateLabAccountingMapping(id, {
      expenseAccountCode: expenseCode,
      payableAccountCode: payableCode,
      autoPostJournal: autoPost,
      customAccountName: customName,
    });

    if (!success) {
      return NextResponse.json({ message: "تعذّر حفظ التعديلات." }, { status: 500 });
    }

    await recordAudit({
      action: "settings.update",
      actor: session.username,
      details: {
        entity: "lab_accounting_mapping",
        id,
        labName: lab.name,
        expenseAccount: expenseCode ? `${expenseCode} (${getAccountName(expenseCode)})` : undefined,
        payableAccount: payableCode ? `${payableCode} (${getAccountName(payableCode)})` : undefined,
        autoPostJournal: autoPost,
        message: `تحديث ربط الحسابات للمختبر: ${lab.name} (حساب المصروف: ${expenseCode ?? lab.expenseAccountCode})`,
      },
    });

    const refreshed = await listLabAccountingMappings();
    return NextResponse.json({ ok: true, mappings: refreshed });
  } catch (error) {
    console.error("Failed to update lab accounting mapping:", error);
    return NextResponse.json({ message: "تعذّر حفظ التعديلات." }, { status: 500 });
  }
}
