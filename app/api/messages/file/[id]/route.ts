import { NextResponse } from "next/server";
import { admittedFileMessagePayload, messageAttachmentMetadata } from "@/lib/legacy-message-attachment";
import { requireSessionStrict } from "@/lib/session";
import { requirePortalSession } from "@/lib/portal-server";
import { canAccessPatient } from "@/lib/patient-access";
import { selectRequestStaffEnvelope } from "@/lib/staff-session-admission";
import { canonicalMessageAttachmentResponse } from "@/lib/canonical-message-attachment";

export const dynamic = "force-dynamic";

/**
 * جسم مرفق رسالة — لطاقم العيادة ومرضاها معًا، كلٌّ بتحقّق وصوله.
 *
 * نفس أسوار جسم الصوت: التحقق قبل فكّ البايت الأول، والمرفق الخاص بين زميلين
 * لا يصل لثالث، ومرفق خيط المريض للطاقم جميعًا وصاحبه وحده من البوابة. الصور
 * تُعرض داخل المحادثة (inline) وPDF يُنزَّل ملفًّا — فالمرفق الطبي وثيقةٌ
 * تُحفظ لا صورةٌ تُتصفح.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const messageId = Number(id);
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return refused("مرفق غير صالح.", 400);
  }

  // (TD-04) الهوية قبل قراءة السجل: بلا جلسة بوابة ولا جلسة طاقم ⇒ 401 دون أن
  // يُقرأ الجسم من القاعدة — فلا يكشف المجهول وجود رسالةٍ برقمها ولا يُحمِّل الخادم جسمها.
  const portal = await requirePortalSession();
  if (!portal) {
    const selected = await selectRequestStaffEnvelope();
    if (selected.kind === "canonical") return canonicalMessageAttachmentResponse(selected.handle, messageId, "file");
    if (selected.kind !== "legacy") return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  }
  const session = portal ? null : await requireSessionStrict();
  if (!portal && !session) {
    return refused("سجّل الدخول للوصول إلى الملف.", 401);
  }

  const meta = await messageAttachmentMetadata(messageId, "file");
  if (!meta) return refused("المرفق غير موجود.", 404);
  // A valid portal identity is used exclusively. A portal refusal never falls
  // through to a coincident staff cookie (nor does a staff refusal become portal).
  if (portal) {
    const mine = meta.senderPatientId === portal.patientId || meta.recipientPatientId === portal.patientId;
    if (!mine) return refused("لا يمكنك الوصول إلى هذا المرفق.", 403);
  } else {
    if (!session) return refused("سجّل الدخول للوصول إلى المرفق.", 401);
    if (meta.senderType === "user" && meta.recipientType === "user") {
      if (meta.senderUserId !== session.userId && meta.recipientUserId !== session.userId) return refused("هذه رسالة خاصة بين زميلين.", 403);
    } else {
      const patientId = meta.recipientPatientId ?? meta.senderPatientId;
      if (patientId && !(await canAccessPatient(session, patientId))) return refused("غير مصرّح لك بالوصول إلى مرفقات هذا المريض.", 403);
      if (!patientId && !(meta.senderType === "user" && meta.recipientType === "staff_all")) return refused("المرفق غير موجود.", 404);
    }
  }
  const payload = await admittedFileMessagePayload(messageId);
  // A concurrent deletion also makes the final body read return null.
  if (!payload) return refused("المرفق غير موجود.", 404);
  return fileResponse(payload.mime, payload.data, payload.name);
}

function refused(message: string, status: number) {
  return NextResponse.json({ message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

function fileResponse(mime: string, base64: string, name: string | null): NextResponse {
  const buffer = Buffer.from(base64, "base64");
  const isImage = mime.startsWith("image/");
  // الاسم في الرأس يُرمَّز UTF-8 الممتد فتصل الأسماء العربية سليمة، ولا يدخل
  // الرأس أي محرف تحكم — sanitizeFileName كفلت ذلك عند الإدراج.
  const encodedName = encodeURIComponent(name ?? "attachment");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(buffer.byteLength),
      "Content-Disposition": `${isImage ? "inline" : "attachment"}; filename*=UTF-8''${encodedName}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    },
  });
}
