import { NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { readHrIdentityPreview } from '@/lib/hr-identity-read';
import { IdentityPreviewError } from '@/lib/hr-identity-preview';
import { readJsonBody, bodyErrorResponse } from '@/lib/http-body';
import { JSON_BODY_LIMIT_BYTES } from '@/lib/security-limits';
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from '@/lib/staff-governance';

export const dynamic = 'force-dynamic';
const headers = NO_STORE_HEADERS;
async function preview(request?: Request) {
  try {
    const guard = await requireLiveGovernanceAccess({
      anyOf: ['hr.staff.manage', 'staff.view'],
      forbiddenMessage: 'معاينة هوية الطاقم تتطلب صلاحية إدارة الطاقم.',
    });
    if (!guard.ok) return guard.response;
    const { session } = guard;
    // POST analyzes a bounded, temporary selection. There is deliberately no apply endpoint.
    const input = request ? await readJsonBody(request, Math.min(JSON_BODY_LIMIT_BYTES, 16_384)) : undefined;
    return NextResponse.json(await readHrIdentityPreview(getPool(), session, input), { headers });
  } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: error instanceof IdentityPreviewError ? error.message : 'تعذّر قراءة مصادر الهوية. لم تُنفّذ أي تغييرات.' },
      { status: error instanceof IdentityPreviewError ? error.status : 503, headers });
  }
}
export async function GET() { return preview(); }
export async function POST(request: Request) { return preview(request); }
