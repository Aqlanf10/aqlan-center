import { NextResponse } from "next/server";
import { voiceMessagePayload } from "@/lib/db";
import { requireSessionStrict } from "@/lib/session";
import { requirePortalSession } from "@/lib/portal-server";
import { canAccessPatient } from "@/lib/patient-access";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * جسم رسالة صوتية — لطاقم العيادة ومرضاها معًا، كلٌّ بتحقّق وصوله.
 *
 * التحقق قبل فكّ البايت الأول لا بعده: الرسالة المباشرة بين زميلين لا يسمعها
 * غيرهما مهما كان دوره، وخيط المريض يسمعه الطاقم جميعًا (الصندوق مشترك) وصاحبه
 * وحده من جهة البوابة.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const messageId = Number(id);
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return NextResponse.json({ message: "رسالة غير صالحة." }, { status: 400 });
  }

  // (TD-04) الهوية قبل قراءة السجل: بلا جلسة بوابة ولا جلسة طاقم ⇒ 401 دون أن
  // يُقرأ الجسم من القاعدة — فلا يكشف المجهول وجود رسالةٍ برقمها ولا يُحمِّل الخادم جسمها.
  const portal = await requirePortalSession();
  const session = portal ? null : await requireSessionStrict();
  if (!portal && !session) {
    return jsonNoStore({ message: "سجّل الدخول لسماع الرسالة." }, 401);
  }
  if (session) {
    const live = await resolveLiveStaffAccess(session).catch(() => null);
    if (!live || !live.isActive) {
      return jsonNoStore({ message: "انتهت الجلسة أو تم إيقاف الحساب." }, 401);
    }
  }

  const payload = await voiceMessagePayload(messageId);
  if (!payload) {
    return jsonNoStore({ message: "الرسالة الصوتية غير موجودة." }, 404);
  }

  if (portal) {
    const mine = payload.senderPatientId === portal.patientId
      || payload.recipientPatientId === portal.patientId;
    if (!mine) {
      return NextResponse.json({ message: "لا يمكنك سماع هذه الرسالة." }, { status: 403 });
    }
    return audioResponse(payload.mime, payload.data);
  }

  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول لسماع الرسالة." }, { status: 401 });
  }

  if (payload.senderType === "user" && payload.recipientType === "user") {
    const participant = payload.senderUserId === session.userId
      || payload.recipientUserId === session.userId;
    if (!participant) {
      return NextResponse.json(
        { message: "هذه رسالة خاصة بين زميلين." },
        { status: 403 },
      );
    }
  }

  const patientId = payload.recipientPatientId ?? payload.senderPatientId;
  if (patientId && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بسماع رسائل هذا المريض." },
      { status: 403 },
    );
  }

  return audioResponse(payload.mime, payload.data);
}

function audioResponse(mime: string, base64: string): NextResponse {
  const buffer = Buffer.from(base64, "base64");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(buffer.byteLength),
      ...NO_STORE_HEADERS,
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    },
  });
}
