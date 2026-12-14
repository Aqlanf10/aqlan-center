import type { StaffCapability } from './staff-capability-catalogue';
export const HR_TABS = ['tasks', 'staff', 'identity', 'contracts', 'attendance', 'leaves', 'payroll', 'reports', 'settings'] as const;
export type HrTab = typeof HR_TABS[number];
export const PROFILE_TABS = ['overview', 'contract', 'attendance', 'leaves'] as const;
export type HrProfileTab = typeof PROFILE_TABS[number];
export function hrId(value: string | null): string {
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? value : '';
}
/** Build only local HR URLs from an allowlist; never copy an external destination. */
export function hrHref(query: string, patch: Record<string, string | null>): string {
  const source = new URLSearchParams(query), params = new URLSearchParams();
  for (const key of ['tab', 'staffId', 'profileTab', 'contractId']) {
    const value = key in patch ? patch[key] : source.get(key);
    if (value && ((key === 'tab' && HR_TABS.includes(value as HrTab))
      || (key === 'profileTab' && PROFILE_TABS.includes(value as HrProfileTab))
      || ((key === 'staffId' || key === 'contractId') && hrId(value)))) params.set(key, value);
  }
  return `/hr${params.size ? `?${params}` : ''}`;
}

// A projection of the canonical endpoint requirements, never an authority.
// Directory access lets a user select staff, not view personnel files.
export const HR_TAB_GRANTS = {
  tasks: ['tasks.use'], staff: ['hr.staff.manage'], identity: ['hr.staff.manage'],
  contracts: ['hr.staff.manage'], attendance: ['hr.attendance.record', 'hr.schedules.manage'],
  leaves: ['hr.leaves.request'], payroll: ['hr.payroll.manage'],
  reports: ['hr.reports.view'], settings: ['hr.settings.edit'],
} as const satisfies Record<HrTab, readonly StaffCapability[]>;
export const HR_ENTRY_GRANTS = Object.freeze([...new Set(Object.values(HR_TAB_GRANTS).flat())]);

type HrSession = { canonical?: boolean; isOwner?: boolean; capabilities?: readonly string[] };
export function governedHr(session: HrSession | null) {
  if (!session?.canonical) return null;
  const grants = new Set(session.capabilities);
  const has = (permission: StaffCapability) => session.isOwner === true || grants.has(permission);
  const allows = (tab: HrTab) => HR_TAB_GRANTS[tab].some(has);
  return {
    has, allows,
    canPay: has('hr.payroll.manage'),
    canLink: has('staff.profile.edit') && has('staff.view'),
    canSelectParties: has('finance.suppliers.view') || has('finance.payments.view') || has('inventory.references.view'),
    canEditContracts: has('hr.staff.manage') && has('hr.payroll.manage'),
    canExport: has('reports.export'),
  };
}
