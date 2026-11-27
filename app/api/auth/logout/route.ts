import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { staffSessionCookieSecure } from "@/lib/sessionCookie";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const response = NextResponse.json({ ok: true });

  const originHdr = (request.headers.get("origin") ?? "").trim().toLowerCase();
  const refererHdr = (request.headers.get("referer") ?? "").trim().toLowerCase();
  const forwardedProto = (request.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim().toLowerCase();
  const isDevHttpsIframe =
    process.env.NODE_ENV !== "production" &&
    (forwardedProto === "https" ||
      originHdr.startsWith("https://") ||
      refererHdr.startsWith("https://") ||
      (process.env.APP_URL ?? "").trim().toLowerCase().startsWith("https://"));

  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    /* (P2-FINAL-1) نفس قرار كوكي الدخول: الإنتاج Secure=true دائمًا — لا
       Host يكتبه العميل ولا ترويسة مُعاد توجيهها يستطيع إطفاءها، والتساهل
       المحلي dev/test-only فوق مضيف محلي حقيقي. */
    secure: isDevHttpsIframe ? true : staffSessionCookieSecure(request.headers.get("host")),
    sameSite: isDevHttpsIframe ? "none" : "lax",     // (P2/S4) مطابقة لسمات كوكي الدخول نفسها
    ...(isDevHttpsIframe ? { partitioned: true } : {}),
    path: "/",
    maxAge: 0,
  });
  return response;
}
