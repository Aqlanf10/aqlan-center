import { NextResponse } from "next/server";
import { getCephAnalysisForCompare } from "@/lib/db";
import { compareAnalyses, comparisonSummary, chronologicalOrder } from "@/lib/cephCompare";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/**
 * مقارنة تحليلين سيفالومتريين. (من مستودع الوكيل الآخر، مكيّفة لأنواعنا.)
 *
 * والترتيب يُفرض هنا لا يُترك للمستدعي: الأقدم «قبل» والأحدث «بعد» — وقلبُهما
 * يقلب كل إشارة وكل حكم، فيُقرأ تراجعٌ على أنه تحسّن. والشاشة تعرض تاريخ كلٍّ
 * منهما بعد ذلك صراحةً.
 */
export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["patients.documents.view", "clinical.ortho.view"],
    forbiddenMessage: "التحليل السيفالومتري يتطلب صلاحية عرض الأشعة أو التقويم.",
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const url = new URL(request.url);
  const first = Number(url.searchParams.get("first"));
  const second = Number(url.searchParams.get("second"));
  if (!Number.isInteger(first) || first <= 0 || !Number.isInteger(second) || second <= 0) {
    return NextResponse.json({ message: "اختر تحليلين للمقارنة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (first === second) {
    return NextResponse.json({ message: "التحليلان واحد — اختر آخر." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const [one, two] = await Promise.all([getCephAnalysisForCompare(first), getCephAnalysisForCompare(second)]);
    if (!one || !two) {
      return NextResponse.json({ message: "أحد التحليلين غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    if (one.patientId !== two.patientId) {
      return NextResponse.json({ message: "التحليلان لمريضين مختلفين." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (!(await canAccessPatient(session, one.patientId, "canViewXrays"))) {
      return NextResponse.json({ message: "غير مصرّح لك بمقارنة تحليلات هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const [before, after] = chronologicalOrder(one, two);
    const comparison = compareAnalyses(before.measurements, after.measurements);
    return NextResponse.json(
      {
        before,
        after,
        comparison,
        summary: comparisonSummary(comparison),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّرت المقارنة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
