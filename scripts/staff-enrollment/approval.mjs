import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export const ENROLLMENT_TARGET = Object.freeze({
  repository: 'Aqlanf10/aqlan-center',
  projectId: '69ad4134-ac96-4c4d-9cb1-17cfef5bb012',
  environmentId: '5e1af89a-8957-43bb-b452-25475ea32692',
  branch: 'fix/experimental-system-maintenance-20261210',
  pullRequest: 57,
});

/** Stable digest of JSON data, independent of object key insertion order. */
export function enrollmentDigest(value) {
  const stable = v => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    if (Array.isArray(v)) return v.map(stable);
    if (v && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]));
    }
    throw new Error('ENROLLMENT_NON_JSON_VALUE');
  };
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

const approvals = new WeakMap();
const refuse = reason => { throw new Error(`ENROLLMENT_${reason}`); };
export const REQUIRED_ENROLLMENT_CHECKS = Object.freeze([
  'Typecheck, Lint, Unit, Audit, Build', 'PostgreSQL 18 integration (1/2)', 'PostgreSQL 18 integration (2/2)',
  'Built-app HTTP security and hosted browser (1/2)', 'Built-app HTTP security and hosted browser (2/2)',
  'Synthetic contract print and watermark', 'Required CI gates (fail closed)',
]);
export function validateEnrollmentCiEvidence(ci, sha) {
  if (!Array.isArray(ci?.check_runs) || ci.total_count > 100) refuse('EXACT_SHA_CI_REQUIRED');
  for (const name of REQUIRED_ENROLLMENT_CHECKS) {
    const matches = ci.check_runs.filter(check => check.name === name && check.app?.slug === 'github-actions');
    if (matches.length !== 1 || matches[0].head_sha !== sha || matches[0].status !== 'completed'
      || matches[0].conclusion !== 'success') refuse('EXACT_SHA_CI_REQUIRED');
  }
}

async function github(path) {
  // Existing GitHub CLI authentication only. Never read or print its credential.
  try {
    const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', path], {
      timeout: 15_000, maxBuffer: 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch { refuse('GITHUB_AUTHENTICATION_UNAVAILABLE'); }
}

/** Private administrative control plane; not imported by any application route.
 * Approval is fetched afresh from GitHub, never accepted as caller-supplied JSON.
 * The repository owner's authenticated identity must explicitly attest to the
 * current account incarnation AND the reviewed mapping by their exact plan digest.
 * A legacy owner receipt is deliberately not consumed as approval authority.
 */
export async function authenticateEnrollmentApproval(plan, commentId) {
  if (!Number.isSafeInteger(commentId) || commentId < 1) refuse('APPROVAL_ID');
  const [repo, actor, pr, comment, ci] = await Promise.all([
    github(`repos/${ENROLLMENT_TARGET.repository}`), github('user'),
    github(`repos/${ENROLLMENT_TARGET.repository}/pulls/57`),
    github(`repos/${ENROLLMENT_TARGET.repository}/issues/comments/${commentId}`),
    github(`repos/${ENROLLMENT_TARGET.repository}/commits/${plan.commitSha}/check-runs?filter=latest&per_page=100`),
  ]);
  const digest = enrollmentDigest(plan);
  validateEnrollmentApprovalEvidence({ plan, digest, repo, actor, pr, comment });
  validateEnrollmentCiEvidence(ci, plan.commitSha);
  const handle = Object.freeze({});
  approvals.set(handle, Object.freeze({ digest, commentId, actorId: actor.id,
    actorLogin: actor.login, url: comment.html_url, expiresAt: Date.parse(plan.expiresAt) }));
  return handle;
}

/** Pure validator for isolated fixtures. Does not create a trusted handle. */
export function validateEnrollmentApprovalEvidence({ plan, digest, repo, actor, pr, comment }, now = Date.now()) {
  if (plan.projectId !== ENROLLMENT_TARGET.projectId || plan.environmentId !== ENROLLMENT_TARGET.environmentId)
    refuse('TARGET');
  if (!/^[a-f0-9]{40}$/.test(plan.commitSha) || !/^[a-f0-9]{64}$/.test(digest)) refuse('PLAN');
  const expires = Date.parse(plan.expiresAt);
  const created = Date.parse(plan.createdAt);
  if (!Number.isFinite(expires) || !Number.isFinite(created) || created > now || expires <= now
    || expires - created > 60 * 60_000 || expires <= created) refuse('APPROVAL_EXPIRED');
  if (repo.full_name !== ENROLLMENT_TARGET.repository || repo.owner?.type !== 'User'
    || repo.owner?.id !== 134778085 || actor.id !== repo.owner.id || actor.type !== 'User'
    || repo.permissions?.admin !== true || comment.user?.id !== actor.id || comment.user?.type !== 'User')
    refuse('INDEPENDENT_OPERATOR_REQUIRED');
  if (pr.number !== 57 || pr.state !== 'open' || pr.merged || pr.head?.sha !== plan.commitSha
    || pr.head?.ref !== ENROLLMENT_TARGET.branch || pr.head?.repo?.full_name !== ENROLLMENT_TARGET.repository)
    refuse('HEAD_CHANGED');
  if (comment.issue_url !== `https://api.github.com/repos/${ENROLLMENT_TARGET.repository}/issues/57`
    || comment.html_url !== `https://github.com/${ENROLLMENT_TARGET.repository}/pull/57#issuecomment-${comment.id}`
    || !Number.isFinite(Date.parse(comment.created_at)) || !Number.isFinite(Date.parse(comment.updated_at))
    || Date.parse(comment.created_at) < created || Date.parse(comment.updated_at) >= expires
    || comment.created_at !== comment.updated_at) refuse('APPROVAL_PROVENANCE');
  const expected = `AQLAN EXPERIMENTAL ENROLLMENT v1\nplan-sha256: ${digest}\nI independently verified the existing owner account incarnation and reviewed every permission, practitioner and HR mapping in this plan. I authorize this exact target and plan until ${plan.expiresAt}.`;
  if (comment.body !== expected) refuse('EXPLICIT_PLAN_APPROVAL_REQUIRED');
}

export function readEnrollmentApproval(handle, plan) {
  const proof = approvals.get(handle);
  if (!proof || proof.digest !== enrollmentDigest(plan) || proof.expiresAt <= Date.now()) refuse('APPROVAL_REQUIRED');
  return proof;
}
