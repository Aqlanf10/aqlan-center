import { NextResponse } from "next/server";
import { caseOverrideTargets, createCaseOverride, listCaseOverrides } from "@/lib/db";
import { parseCaseOverrideRequest } from "@/lib/commission-override-input";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";

export const dynamic = "force-dynamic";

/**
 * (COMM-DETAIL-1 · F-11) النسبة الخاصة بالحالة — للمدير وحده: قراءةً وتعيينًا وإلغاءً.
 * كل كتابة صفٌّ جديد مسبَّب في سجلٍّ إلحاقيّ مع سطر تدقيق في المعاملة نفسها.
 * (الكاشير والمحاسب خارج هذا المسار عند الباب — lib/role-routes.ts.)
 */
const FORBIDDEN = "النسب الخاصة بالحالات للمدير وحده.";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: FORBIDDEN,
  });
  if (!guard.ok) return guard.response;
  const raw = new URL(request.url).searchParams.get("patientId");
  const patientId = raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
  try {
    const [overrides, targets] = await Promise.all([
      listCaseOverrides({ patientId }),
      patientId ? caseOverrideTargets(patientId) : Promise.resolve(null),
    ]);
    return NextResponse.json({ overrides, targets }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل النسب الخاصة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["settings.finance.edit"],
    forbiddenMessage: FORBIDDEN,
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;
  /* الجسم بحدّه المركزي (ماسح القارئات)؛ JSON غير صالح يُعامَل كطلبٍ فارغ فتردّه رسالة التحقق العربية. */
  let body: unknown = null;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
  }
  const parsed = parseCaseOverrideRequest(body);
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400, headers: NO_STORE_HEADERS });
  try {
    const result = await createCaseOverride({ ...parsed.value, actor: session.username, actorRole: session.role });
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE_HEADERS });
    return NextResponse.json({ override: result.override }, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ النسبة الخاصة." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
