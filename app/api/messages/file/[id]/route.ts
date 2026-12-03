import { NextResponse } from "next/server";
import { fileMessagePayload } from "@/lib/db";
import { requireSessionStrict } from "@/lib/session";
import { requirePortalSession } from "@/lib/portal-server";
import { canAccessPatient } from "@/lib/patient-access";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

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
    return NextResponse.json({ message: "مرفق غير صالح." }, { status: 400 });
  }

  // (TD-04) الهوية قبل قراءة السجل: بلا جلسة بوابة ولا جلسة طاقم ⇒ 401 دون أن
  // يُقرأ الجسم من القاعدة — فلا يكشف المجهول وجود رسالةٍ برقمها ولا يُحمِّل الخادم جسمها.
  const portal = await requirePortalSession();
  const session = portal ? null : await requireSessionStrict();
  if (!portal && !session) {
    return jsonNoStore({ message: "سجّل الدخول للوصول إلى الملف." }, 401);
  }
  if (session) {
    const live = await resolveLiveStaffAccess(session).catch(() => null);
    if (!live || !live.isActive) {
      return jsonNoStore({ message: "انتهت الجلسة أو تم إيقاف الحساب." }, 401);
    }
  }

  const payload = await fileMessagePayload(messageId);
  if (!payload) {
    return jsonNoStore({ message: "المرفق غير موجود." }, 404);
  }

  if (portal) {
    const mine = payload.senderPatientId === portal.patientId
      || payload.recipientPatientId === portal.patientId;
    if (!mine) {
      return NextResponse.json({ message: "لا يمكنك الوصول إلى هذا الملف." }, { status: 403 });
    }
    return fileResponse(payload.mime, payload.data, payload.name);
  }

  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول للوصول إلى الملف." }, { status: 401 });
  }

  if (payload.senderType === "user" && payload.recipientType === "user") {
    const participant = payload.senderUserId === session.userId
      || payload.recipientUserId === session.userId;
    if (!participant) {
      return NextResponse.json(
        { message: "هذا مرفق رسالة خاصة بين زميلين." },
        { status: 403 },
      );
    }
  }

  const patientId = payload.recipientPatientId ?? payload.senderPatientId;
  if (patientId && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بالوصول إلى مرفقات هذا المريض." },
      { status: 403 },
    );
  }

  return fileResponse(payload.mime, payload.data, payload.name);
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
      ...NO_STORE_HEADERS,
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    },
  });
}
