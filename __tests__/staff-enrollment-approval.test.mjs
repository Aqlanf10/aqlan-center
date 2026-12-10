import { describe, expect, it } from 'vitest';
import { ENROLLMENT_TARGET, REQUIRED_ENROLLMENT_CHECKS, enrollmentDigest, validateEnrollmentCiEvidence, validateEnrollmentApprovalEvidence, readEnrollmentApproval } from '../scripts/staff-enrollment/approval.mjs';

function evidence() {
  const now = Date.now();
  const plan = { ...ENROLLMENT_TARGET, commitSha: 'a'.repeat(40), createdAt: new Date(now-1000).toISOString(), expiresAt: new Date(now+60000).toISOString() };
  const digest = enrollmentDigest(plan);
  const actor = { id: 134778085, login: 'Aqlanf10', type: 'User' };
  const time = new Date(now).toISOString();
  return { plan, digest, repo: { full_name: ENROLLMENT_TARGET.repository, owner: actor, permissions: { admin: true } }, actor,
    pr: { number: 57, state: 'open', merged: false, head: { sha: plan.commitSha, ref: ENROLLMENT_TARGET.branch, repo: { full_name: ENROLLMENT_TARGET.repository } } },
    comment: { id: 42, user: actor, created_at: time, updated_at: time,
      issue_url: `https://api.github.com/repos/${ENROLLMENT_TARGET.repository}/issues/57`,
      html_url: `https://github.com/${ENROLLMENT_TARGET.repository}/pull/57#issuecomment-42`,
      body: `AQLAN EXPERIMENTAL ENROLLMENT v1\nplan-sha256: ${digest}\nI independently verified the existing owner account incarnation and reviewed every permission, practitioner and HR mapping in this plan. I authorize this exact target and plan until ${plan.expiresAt}.` } };
}
describe('independent enrollment approval', () => {
  it('requires all seven exact-SHA successful GitHub Actions checks', () => {
    const sha = 'a'.repeat(40);
    const ci = { total_count:7,check_runs:REQUIRED_ENROLLMENT_CHECKS.map(name => ({name,app:{slug:'github-actions'},head_sha:sha,status:'completed',conclusion:'success'})) };
    expect(() => validateEnrollmentCiEvidence(ci,sha)).not.toThrow();
    for (const conclusion of ['skipped','failure','neutral',null]) {
      expect(() => validateEnrollmentCiEvidence({...ci,check_runs:ci.check_runs.map((c,i)=>i===0?{...c,conclusion}:c)},sha)).toThrow();
    }
    expect(() => validateEnrollmentCiEvidence(ci,'b'.repeat(40))).toThrow();
    expect(() => validateEnrollmentCiEvidence({...ci,check_runs:ci.check_runs.slice(1)},sha)).toThrow();
  });
  it('accepts exact independently authenticated attestation only', () => expect(() => validateEnrollmentApprovalEvidence(evidence())).not.toThrow());
  it('does not turn a validated JSON record into execution authority', () => expect(() => readEnrollmentApproval(evidence(), {})).toThrow('APPROVAL_REQUIRED'));
  it('digests all nested fields in stable key order', () => {
    expect(enrollmentDigest({ b: { y: 2, x: 1 }, a: 3 })).toBe(enrollmentDigest({ a: 3, b: { x: 1, y: 2 } }));
    expect(enrollmentDigest({ a: 1 })).not.toBe(enrollmentDigest({ a: 2 }));
    expect(() => enrollmentDigest({ a: undefined })).toThrow();
  });
  for (const [label, mutate] of [
    ['another target', e => { e.plan.environmentId = 'other'; }],
    ['expired approval', e => { e.plan.expiresAt = new Date(0).toISOString(); }],
    ['an application role presented as identity', e => { e.actor.id = 7; }],
    ['operator without admin permission', e => { e.repo.permissions.admin = false; }],
    ['changed head', e => { e.pr.head.sha = 'b'.repeat(40); }],
    ['another repository', e => { e.pr.head.repo.full_name = 'elsewhere/repo'; }],
    ['another PR', e => { e.comment.issue_url = e.comment.issue_url.replace('/57', '/58'); }],
    ['edited approval', e => { e.comment.updated_at = new Date(Date.now()+1).toISOString(); }],
    ['receipt or generic approval', e => { e.comment.body = 'approved owner receipt'; }],
    ['invalid timestamp', e => { e.comment.created_at = e.comment.updated_at = 'invalid'; }],
  ]) it(`rejects ${label}`, () => { const e = evidence(); mutate(e); expect(() => validateEnrollmentApprovalEvidence(e)).toThrow(); });
});
