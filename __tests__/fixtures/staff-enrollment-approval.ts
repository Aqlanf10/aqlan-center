/** Synthetic GitHub transport fixture only. No live approval or credentials. */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENROLLMENT_TARGET, REQUIRED_ENROLLMENT_CHECKS, enrollmentDigest, authenticateEnrollmentApproval } from '../../scripts/staff-enrollment/approval.mjs';

export async function syntheticEnrollmentApproval(plan: { commitSha: string; expiresAt: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-enrollment-approval-'));
  const previous = process.env.PATH;
  const actor = { id: 134778085, login: 'synthetic-independent-operator', type: 'User' };
  const timestamp = new Date().toISOString();
  const repository = ENROLLMENT_TARGET.repository;
  const evidence = {
    [`repos/${repository}`]: { full_name: repository, owner: actor, permissions: { admin: true } },
    user: actor,
    [`repos/${repository}/commits/${plan.commitSha}/check-runs?filter=latest&per_page=100`]: {
      total_count: 7, check_runs: REQUIRED_ENROLLMENT_CHECKS.map(name => ({ name, app:{slug:'github-actions'}, head_sha:plan.commitSha,status:'completed',conclusion:'success' })),
    },
    [`repos/${repository}/pulls/57`]: { number: 57, state: 'open', merged: false,
      head: { sha: plan.commitSha, ref: ENROLLMENT_TARGET.branch, repo: { full_name: repository } } },
    [`repos/${repository}/issues/comments/42`]: { id: 42, user: actor, created_at: timestamp, updated_at: timestamp,
      issue_url: `https://api.github.com/repos/${repository}/issues/57`,
      html_url: `https://github.com/${repository}/pull/57#issuecomment-42`,
      body: `AQLAN EXPERIMENTAL ENROLLMENT v1\nplan-sha256: ${enrollmentDigest(plan)}\nI independently verified the existing owner account incarnation and reviewed every permission, practitioner and HR mapping in this plan. I authorize this exact target and plan until ${plan.expiresAt}.` },
  };
  writeFileSync(join(dir, 'evidence.json'), JSON.stringify(evidence), { mode: 0o600 });
  writeFileSync(join(dir, 'gh'), `#!${process.execPath}\nconst fs=require('node:fs');const path=require('node:path');const e=JSON.parse(fs.readFileSync(path.join(__dirname,'evidence.json'),'utf8'));const args=process.argv.slice(2);if(args[0]!=='api'||args[1]!=='--hostname'||args[2]!=='github.com'||!e[args[3]])process.exit(1);process.stdout.write(JSON.stringify(e[args[3]]));\n`, { mode: 0o700 });
  process.env.PATH = `${dir}:${previous}`;
  try { return await authenticateEnrollmentApproval(plan, 42); }
  finally { process.env.PATH = previous; rmSync(dir, { recursive: true }); }
}
