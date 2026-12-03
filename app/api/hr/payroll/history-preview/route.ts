import { NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { HrHistoryError } from '@/lib/hr-temporal-request';
import { admittedHrHistoryAuthority, hrHistoryErrorResponse } from '@/lib/hr-temporal-http';
import { readHrPayrollHistory } from '@/lib/hr-payroll-temporal-read';
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from '@/lib/staff-governance';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const gate = await requireLiveGovernanceAccess({
      anyOf: ['hr.payroll.manage', 'hr.staff.manage'],
      forbiddenMessage: 'سجل الرواتب محصور بصاحب صلاحية الرواتب أو الموارد البشرية.',
    });
    if (!gate.ok) return gate.response;
    const authority = admittedHrHistoryAuthority(request, gate.session), params = new URL(request.url).searchParams;
    if ([...params.keys()].some(key => !['staffId', 'from', 'to'].includes(key)) || !/^[1-9]\d*$/.test(params.get('staffId') ?? '')) throw new HrHistoryError('invalid_request', 'اختر الموظف وحدود الفترة فقط؛ لا يقبل الطلب صلاحيات أو قرار تناسب من العميل.', 400);
    return NextResponse.json(await readHrPayrollHistory(getPool(), authority, Number(params.get('staffId')), params.get('from') ?? '', params.get('to') ?? ''), { headers: NO_STORE_HEADERS });
  } catch (error) { return hrHistoryErrorResponse(error); }
}
