import { hrStaffHistoryGet, hrStaffHistoryPost } from '@/lib/hr-temporal-http';
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from '@/lib/staff-governance';
export const dynamic = 'force-dynamic';
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const gate = await requireLiveGovernanceAccess({ anyOf: ['hr.staff.manage', 'hr.attendance.manage'] });
  if (!gate.ok) return gate.response;
  const res = await hrStaffHistoryGet(request, context, 'schedule', gate.session);
  res.headers.set('Cache-Control', NO_STORE_HEADERS['Cache-Control']);
  return res;
};
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const gate = await requireLiveGovernanceAccess({ anyOf: ['hr.staff.manage', 'hr.attendance.manage'] });
  if (!gate.ok) return gate.response;
  const res = await hrStaffHistoryPost(request, context, 'schedule', gate.session);
  res.headers.set('Cache-Control', NO_STORE_HEADERS['Cache-Control']);
  return res;
};
