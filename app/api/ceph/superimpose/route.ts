import { NextResponse } from "next/server";
import { getCephAnalysisForCompare } from "@/lib/db";
import { chronologicalOrder } from "@/lib/cephCompare";
import { referenceLines, superimposeOnSN } from "@/lib/cephSuperimpose";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/**
 * تراكب تحليلين — الأقدم تبقى مكانها والأحدث تُنقل إليها.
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
    return NextResponse.json({ message: "اختر تحليلين للتراكب." }, { status: 400, headers: NO_STORE_HEADERS });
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
      return NextResponse.json({ message: "غير مصرّح لك بتراكب تحليلات هذا المريض." }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const [before, after] = chronologicalOrder(one, two);

    const placed = superimposeOnSN(
      { points: before.points, mmPerPixel: before.mmPerPixel },
      { points: after.points, mmPerPixel: after.mmPerPixel },
    );
    if (!placed.ok) {
      return NextResponse.json({ message: placed.message }, { status: 409, headers: NO_STORE_HEADERS });
    }

    return NextResponse.json(
      {
        before: {
          id: before.id, phase: before.phase, xrayDate: before.xrayDate,
          documentId: before.documentId,
          documentWidth: before.documentWidth, documentHeight: before.documentHeight,
          lines: referenceLines(before.points),
        },
        after: {
          id: after.id, phase: after.phase, xrayDate: after.xrayDate,
          documentId: after.documentId,
          lines: referenceLines(placed.value.points),
        },
        rotationDegrees: placed.value.rotationDegrees,
        cranialBaseBefore: placed.value.cranialBaseBefore,
        cranialBaseAfter: placed.value.cranialBaseAfter,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر التراكب." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
