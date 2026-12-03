import { NextResponse } from "next/server";
import { listSettingHistory } from "@/lib/db";
import { hasAnyLiveCap, NO_STORE_HEADERS, omitKeys, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * سجلّ تغييرات الإعدادات المركزية.
 *
 * يُستخرج بتمييزٍ مزدوج (`entity = clinic_setting` مع فعلٍ من عائلة
 * `clinic_settings.*`)، فلا يختلط بأفعال المختبرات التي تستعمل الاسم القديم
 * `settings.update`. والسرّ يظهر بحالته المعنوية لا بقيمته — لأن قيمته لم تُكتب أصلًا.
 */
export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["audit.view", "settings.view"],
    forbiddenMessage: "سجلّ الإعدادات يتطلب صلاحية عرض الإعدادات أو سجلّ التدقيق.",
  });
  if (!gate.ok) return gate.response;
  const { actor } = gate;
  const url = new URL(request.url);
  const text = (name: string): string | null => {
    const value = url.searchParams.get(name);
    return value && value.trim() ? value.trim() : null;
  };
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const beforeId = text("beforeId");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500
    || (beforeId !== null && !/^[1-9]\d{0,18}$/.test(beforeId))
    || [text("from"), text("to")].some((date) => date !== null
      && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))))) {
    return jsonNoStore({ message: "مرشحات السجل غير صالحة." }, 400);
  }
  const canSeeFinanceSettings = hasAnyLiveCap(actor, [
    "settings.finance.edit",
    "reports.financial.view",
    "finance.clinic_totals.view",
  ]);
  try {
    const entries = await listSettingHistory({
      key: text("key"), category: text("category"), actor: text("actor"),
      from: text("from"), to: text("to"),
      limit, beforeId, action: text("action"),
    });
    const safeEntries = canSeeFinanceSettings
      ? entries
      : entries.map((entry) => {
        const isFinancial = entry.key.startsWith("finance.")
          || entry.category === "finance"
          || entry.category === "المالية";
        return isFinancial ? omitKeys(entry, ["before", "after"]) : entry;
      });
    return jsonNoStore(safeEntries);
  } catch {
    return jsonNoStore({ message: "فشل تحميل سجلّ الإعدادات." }, 500);
  }
}
