import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { findPatientIdByNumber, getPatient, mergeDuplicatePatient } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (P2-7 / Slice 79) دمج ملفٍّ مكرَّر في هذا الملف — يتطلب صلاحية `patients.archive` الحيّة (أو المالك)
 * ونطاق وصول على كلا الملفين، وإظهار `counts` المالية عند التعارض محصور بمن يملك `finance.patient_balance.view`.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  const canMerge = liveAccess
    ? Boolean(liveAccess.isActive && (liveAccess.isOwner || liveAccess.effective["patients.archive"]))
    : isAdmin(session.role);
  if (!canMerge) {
    return NextResponse.json({ message: "دمج الملفات يتطلب صلاحية أرشفة ودمج ملفات المرضى." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const { id: rawId } = await context.params;
  const targetId = Number(rawId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const duplicateNumber = typeof source.duplicatePatientNumber === "string" ? source.duplicatePatientNumber.trim() : "";
  const confirmNumber = typeof source.confirmDuplicateNumber === "string" ? source.confirmDuplicateNumber.trim() : "";
  const reason = typeof source.reason === "string" && source.reason.trim() ? source.reason.trim().slice(0, 300) : null;
  if (!duplicateNumber) {
    return NextResponse.json({ message: "اكتب رقم الملف المكرر." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (confirmNumber.toUpperCase() !== duplicateNumber.toUpperCase()) {
    return NextResponse.json({ message: "أعد كتابة رقم الملف المكرر نفسه للتأكيد." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    const [sourceId, target] = await Promise.all([findPatientIdByNumber(duplicateNumber), getPatient(targetId)]);
    if (!target) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
    if (!sourceId) return NextResponse.json({ message: "لا يوجد ملف بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });

    if (liveAccess && !liveAccess.isOwner && liveAccess.patientScope !== "all") {
      if (liveAccess.patientScope === "none") {
        return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const [canTarget, canSource] = await Promise.all([
        canAccessPatient(session, targetId).catch(() => false),
        canAccessPatient(session, sourceId).catch(() => false),
      ]);
      if (!canTarget) return NextResponse.json({ message: "لا يوجد مريض بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
      if (!canSource) return NextResponse.json({ message: "لا يوجد ملف بهذا الرقم." }, { status: 404, headers: NO_STORE_HEADERS });
    }

    const result = await mergeDuplicatePatient(sourceId, targetId, {
      actor: session.username, actorRole: session.role, reason,
    });
    if (!result.ok) {
      const messages: Record<typeof result.reason, [string, number]> = {
        same_patient: ["لا يُدمج الملف في نفسه.", 400],
        not_found: ["لا يوجد ملف بهذا الرقم.", 404],
        source_has_financial_history: [
          "الملف المكرر له أثر مالي (دفعات أو حركات مخزون أو رصيد افتتاحي أو سجل مالي سابق، ولو كان مسدّدًا بالكامل). لا يمكن نقل هذه السجلات بالدمج. راجع الملفين واختيار الملف الأساسي قبل المحاولة.",
          409,
        ],
        conflict: ["تعارضٌ يمنع الدمج (سجلٌّ لا يتكرر لكل مريض موجودٌ في الملفين). لم يُغيَّر شيء.", 409],
      };
      const [message, status] = messages[result.reason];
      const canSeeFinancialCounts = liveAccess
        ? Boolean(liveAccess.isOwner || liveAccess.effective["finance.patient_balance.view"])
        : isAdmin(session.role);
      const bodyPayload: Record<string, unknown> = { message };
      if (result.reason !== "source_has_financial_history" || canSeeFinancialCounts) {
        bodyPayload.counts = result.counts ?? {};
      }
      return NextResponse.json(bodyPayload, { status, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      {
        message: `دُمج الملف ${duplicateNumber} في ملف «${target.fullName}» وحُذف المكرر.`,
        moved: result.moved,
        patient: result.target,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر دمج الملفين. أعد المحاولة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
