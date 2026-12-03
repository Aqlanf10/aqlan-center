import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { recordAudit } from "@/lib/db";
import { readSessionPayload } from "@/lib/session";
import { hmacSessionIdAuditDigest, revokeSessionId } from "@/lib/session-revocation";
import { staffSessionCookieSecure } from "@/lib/sessionCookie";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const payload = await readSessionPayload().catch(() => null);
  if (payload) {
    // Revoke the session server-side immediately so a copied cookie or Bearer token
    // cannot be replayed after logout (HANDOFF §5.5 Login Security).
    revokeSessionId(payload.sessionId, payload.expiresAt);
    await recordAudit({
      action: "auth.logout",
      entity: "user",
      entityId: payload.userId,
      entityLabel: payload.username,
      details: {
        sessionDigest: payload.sessionId
          ? hmacSessionIdAuditDigest(payload.sessionId)
          : "legacy_token",
      },
      actor: payload.username,
      actorRole: payload.role,
    }).catch(() => {});
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "private, no-store" } },
  );

  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    /* (P2-FINAL-1) نفس قرار كوكي الدخول: الإنتاج Secure=true دائمًا — لا
       Host يكتبه العميل ولا ترويسة مُعاد توجيهها يستطيع إطفاءها، والتساهل
       المحلي dev/test-only فوق مضيف محلي حقيقي. */
    secure: staffSessionCookieSecure(request.headers.get("host")),
    sameSite: "lax", // (P2/S4) مطابقة لسمات كوكي الدخول نفسها
    path: "/",
    maxAge: 0,
  });
  return response;
}
