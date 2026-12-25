import {describe,it,expect} from 'vitest';
import {canonicalPageFor,canonicalPageAllowed,canonicalPagesFor} from '../lib/canonical-navigation';
import {commissionReadIdentity} from '../lib/commission-ui-scope';
import type {SessionInfo} from '../components/SessionProvider';

describe('Classic finance links use existing governed grants',()=>{
 it('registers the exact commission page without admitting unrelated finance pages',()=>{
  const page=canonicalPageFor('/finance/commissions')!;
  expect(page).not.toBeNull();expect(canonicalPageFor('/finance/commissions/unknown')).toBeNull();
  expect(canonicalPageAllowed(page,[],false)).toBe(false);
  expect(canonicalPageAllowed(page,['finance.commissions.view-own'],false,{linkedClinician:false})).toBe(false);
  expect(canonicalPageAllowed(page,['finance.commissions.view-own'],false,{linkedClinician:true})).toBe(true);
  expect(canonicalPageAllowed(page,['finance.commissions.view-all'],false)).toBe(true);
  expect(canonicalPageAllowed(page,['finance.shifts.view'],false)).toBe(false);
  expect(canonicalPageAllowed(page,[],true)).toBe(true);
  expect(canonicalPageFor('/finance/accounting')).not.toBeNull();
  expect(canonicalPageAllowed(canonicalPageFor('/finance/accounting')!,['finance.commissions.view-all'],false,{role:'accountant'})).toBe(false);
  expect(canonicalPageAllowed(canonicalPageFor('/finance/accounting')!,['reports.financial.view'],false,{role:'reception'})).toBe(false);
  expect(canonicalPageAllowed(canonicalPageFor('/finance/accounting')!,['reports.financial.view'],false,{role:'accountant'})).toBe(true);
 });
 it('registers only exact FX, expense categories, and financial service price routes with their distinct read grants',()=>{
  const cases=[['/finance/fx','finance.reconciliation.view'],['/finance/expense-categories','finance.expenses.view'],['/finance/services','finance.service-prices.view']] as const;
  for(const [path,grant] of cases){
   const page=canonicalPageFor(path)!;
   expect(page).not.toBeNull();
   expect(canonicalPageFor(path+'/unknown')).toBeNull();
   expect(canonicalPageAllowed(page,[],false,{role:'admin'})).toBe(false);
   expect(canonicalPageAllowed(page,['settings.finance.edit','finance.service-prices.edit'],false,{role:'admin'})).toBe(false);
   expect(canonicalPageAllowed(page,[grant],false,{role:'assistant'})).toBe(true);
   expect(canonicalPageAllowed(page,[],true)).toBe(true);
   for(const [,other] of cases) if(other!==grant) expect(canonicalPageAllowed(page,[other],false,{role:'accountant'})).toBe(false);
  }
 });
 it('lab accounting uses exact reconciliation read, not clinical lab or admin role',()=>{
  const page=canonicalPageFor('/finance/lab-accounting')!;
  expect(page).not.toBeNull();
  expect(canonicalPageFor('/finance/lab-accounting/extra')).toBeNull();
  expect(canonicalPageAllowed(page,[],false,{role:'admin'})).toBe(false);
  expect(canonicalPageAllowed(page,['clinical.lab.view'],false,{role:'doctor'})).toBe(false);
  expect(canonicalPageAllowed(page,['finance.reconciliation.view'],false,{role:'accountant'})).toBe(true);
  expect(canonicalPageAllowed(page,[],true)).toBe(true);
 });
 it('opening entries are independent for scoped patients and explicitly permitted parties',()=>{
  const page=canonicalPageFor('/finance/opening')!;
  expect(page).not.toBeNull();
  expect(canonicalPageFor('/finance/opening/extra')).toBeNull();
  expect(canonicalPageAllowed(page,[],false,{role:'admin'})).toBe(false);
  expect(canonicalPageAllowed(page,['finance.reconciliation.view'],false,{patientScope:'none'})).toBe(false);
  expect(canonicalPageAllowed(page,['finance.reconciliation.view'],false,{patientScope:'own'})).toBe(true);
  expect(canonicalPageAllowed(page,['finance.opening-balances.manage'],false,{patientScope:'none'})).toBe(true);
  expect(canonicalPageAllowed(page,[],true)).toBe(true);
 });
 it('installment overview requires both financial read grants and a patient scope',()=>{
  const page=canonicalPageFor('/finance/plans')!;
  expect(page).not.toBeNull();
  expect(canonicalPageFor('/finance/plans/extra')).toBeNull();
  const grants=['finance.invoices.view','finance.patient-ledger.view'];
  expect(canonicalPageAllowed(page,[grants[0]],false,{patientScope:'all'})).toBe(false);
  expect(canonicalPageAllowed(page,[grants[1]],false,{patientScope:'own'})).toBe(false);
  expect(canonicalPageAllowed(page,grants,false,{patientScope:'none'})).toBe(false);
  expect(canonicalPageAllowed(page,grants,false,{patientScope:'own'})).toBe(true);
  expect(canonicalPageAllowed(page,[],true)).toBe(true);
 });
 it('commission statement link inherits only existing commission read grants and is not a navigation entry',()=>{
  const print=canonicalPageFor('/print/commission-statement/12')!;
  expect(print).not.toBeNull();expect(canonicalPageAllowed(print,[],false)).toBe(false);
  expect(canonicalPageAllowed(print,['finance.commissions.view-own'],false,{linkedClinician:false})).toBe(false);
  expect(canonicalPageAllowed(print,['finance.commissions.view-own'],false,{linkedClinician:true})).toBe(true);
  expect(canonicalPagesFor(['finance.commissions.view-own'],false,{linkedClinician:true}).map(p=>p.href)).toEqual(['/finance/commissions','/account']);
 });
 it('read identity changes with grant, owner, account and record-scope refresh without changing roles',()=>{
  const session:SessionInfo={username:'synthetic-reader',role:'doctor',canonical:true,capabilities:['finance.commissions.view-own'],patientScope:'own'};
  const key=commissionReadIdentity(session);
  for(const change of [{username:'synthetic-other'},{isOwner:true},{capabilities:['finance.commissions.view-all']},{patientScope:'none' as const},{canonical:false}])
   expect(commissionReadIdentity({...session,...change})).not.toBe(key);
  expect(commissionReadIdentity({...session,capabilities:['finance.commissions.view-all','finance.commissions.view-own']}))
   .toBe(commissionReadIdentity({...session,capabilities:['finance.commissions.view-own','finance.commissions.view-all']}));
 });
});
