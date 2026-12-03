import { NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { admittedHrHistoryAuthority, hrHistoryErrorResponse } from '@/lib/hr-temporal-http';
import { readHrPolicyHistories, withHrHistoryRead } from '@/lib/hr-temporal-read';
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from '@/lib/staff-governance';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const gate = await requireLiveGovernanceAccess({
      anyOf: ['hr.staff.manage', 'hr.payroll.manage'],
      forbiddenMessage: 'سجل سياسات الموارد البشرية محصور بصاحب الصلاحية.',
    });
    if (!gate.ok) return gate.response;
    const authority = admittedHrHistoryAuthority(request, gate.session);
    return NextResponse.json(await withHrHistoryRead(getPool(), authority, async client => ({ activation: 'documented_only', policies: await readHrPolicyHistories(client), warning: 'شروط موثقة وليست معادلات مالية؛ غياب السياسة أو اعتمادها يبقى غير محسوم.' })), { headers: NO_STORE_HEADERS });
  } catch (error) { return hrHistoryErrorResponse(error); }
}
