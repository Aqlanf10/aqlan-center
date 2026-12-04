import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { recordAudit, recordPrint } from "@/lib/db";
import { selectRequestStaffEnvelope } from "@/lib/staff-session-admission";
import { canonicalErrorResponse, NO_STORE } from "@/lib/canonical-route";
import { registerCanonicalReceiptPrint, registerLegacyReceiptPrint } from "@/lib/receipt-print-audit";
import { canHandleMoney, isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DOC_TYPES = ["receipt", "invoice", "voucher", "statement", "prescription"] as const;

/**
 * يسجّل طبعة مستند ويقول إن كانت إعادة.
 *
 * يُستدعى عند الضغط على «اطبع» لا عند فتح الصفحة: فتحُ الصفحة للمراجعة ليس طباعة،
 * وعدّه طباعةً يجعل كل سند يُراجَع مرةً يظهر «معاد طبعه» زورًا — فتفقد العلامة معناها.
 */
export async function POST(request: Request) {
  const selected = await selectRequestStaffEnvelope();
  const session = selected.kind === "legacy" ? await requireSession() : null;
  if (!session && selected.kind !== "canonical") {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const docType = String(source.docType ?? "");
  const docId = String(source.docId ?? "");
  if (!(DOC_TYPES as readonly string[]).includes(docType) || !docId) {
    return NextResponse.json({ message: "مستند غير معروف." }, { status: 400 });
  }

  if (docType === "receipt") {
    const id = Number(docId);
    if (!/^[1-9][0-9]*$/.test(docId) || !Number.isSafeInteger(id)) return NextResponse.json({ message: "رقم سند غير صالح." }, { status: 400, headers: NO_STORE });
    try {
      const result = selected.kind === "canonical"
        ? await registerCanonicalReceiptPrint(selected.handle, id)
        : session ? await registerLegacyReceiptPrint(session, id) : null;
      if (!result) return NextResponse.json({ message: "السند غير متاح." }, { status: 404, headers: NO_STORE });
      return NextResponse.json(result, { headers: NO_STORE });
    } catch (error) { return canonicalErrorResponse(error); }
  }
  if (!session) return NextResponse.json({ message: "تسجيل هذه الوثيقة غير متاح." }, { status: 403, headers: NO_STORE });

  /* الوصفات وثائق سريرية: طباعتها وإعادة طباعتها للطبيب والمدير — والسندات
     المالية للإدارة والاستقبال. فحص النوع قبل فحص الدور. */
  if (docType === "prescription") {
    if (!isAdmin(session.role) && session.role !== "doctor") {
      return NextResponse.json({ message: "طباعة الوصفات للطبيب والمدير." }, { status: 403 });
    }
  } else if (!canHandleMoney(session.role)) {
    return NextResponse.json({ message: "المستندات المالية للإدارة والاستقبال." }, { status: 403 });
  }

  try {
    const previous = await recordPrint({ docType, docId, printedBy: session.username });
    if (previous > 0) {
      await recordAudit({
        action: "document.reprint", entity: docType, entityId: docId,
        details: { الطبعة_رقم: previous + 1 },
        actor: session.username, actorRole: session.role,
      });
    }
    return NextResponse.json({ reprint: previous > 0, previous });
  } catch {
    // الطباعة لا تُمنع لتعذّر التسجيل: ورقةٌ بلا علامة أهون من مريض بلا سند.
    return NextResponse.json({ reprint: false, previous: 0 });
  }
}
