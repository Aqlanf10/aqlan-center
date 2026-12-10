/** Run with node --import tsx scripts/staff-enrollment/run.mjs. No HTTP route. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from 'pg';
import { ENROLLMENT_TARGET, authenticateEnrollmentApproval, enrollmentDigest } from './approval.mjs';
import { prepareEnrollment, commitEnrollment, inspectEnrollmentOutcome } from './transition.mjs';
import { resolveEnrollmentTargetVariables } from './target.mjs';

const execute = promisify(execFile);
const fail = () => { throw new Error('ENROLLMENT_AUTHENTICATED_TARGET_UNAVAILABLE'); };
async function railway(args) {
  try {
    const { stdout } = await execute('railway', args, { timeout: 20_000, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout);
  } catch { fail(); }
}

async function targetConnection(input) {
  // Existing, separately authenticated Railway operator session. Application
  // request fields and environment labels cannot select a connection.
  const actor = await railway(['whoami', '--json']);
  const variables = service => railway(['variable', 'list', '--json', '--project', ENROLLMENT_TARGET.projectId,
    '--environment', ENROLLMENT_TARGET.environmentId, '--service', service]);
  const [app, db] = await Promise.all([variables(input.serviceId), variables(input.databaseServiceId)]);
  return resolveEnrollmentTargetVariables(input, actor, app, db);
}

async function main() {
  const [command, file, argument] = process.argv.slice(2);
  if (!['prepare', 'commit', 'status'].includes(command) || !file
    || (command === 'status' ? process.argv.length !== 5 : !argument || process.argv.length !== 6))
    throw new Error('Usage: prepare <mapping.json> <new-plan.json> | commit <plan.json> <approval-comment-id> | status <plan.json>');
  const input = JSON.parse(readFileSync(file, 'utf8'));
  if (command !== 'status') {
    const root = new URL('../../', import.meta.url);
    const options = { cwd: root, timeout: 10_000, maxBuffer: 1024 * 1024 };
    const head = await execute('git', ['rev-parse', 'HEAD'], options);
    const status = await execute('git', ['status', '--porcelain'], options);
    if (head.stdout.trim() !== input.commitSha || status.stdout.trim()) throw new Error('ENROLLMENT_CLEAN_EXACT_SHA_REQUIRED');
  }
  const { connectionString, ssl, operatorDigest } = await targetConnection(input);
  const client = new Client({ connectionString, ssl, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    if (command === 'prepare') {
      const plan = await prepareEnrollment(client, { ...input, railwayOperatorDigest:operatorDigest });
      writeFileSync(argument, `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify({ status: 'prepared-not-authorizing', digest: enrollmentDigest(plan), operationId: plan.operationId, expiresAt: plan.expiresAt }));
    } else if (command === 'commit') {
      const approval = await authenticateEnrollmentApproval(input, Number(argument));
      const result = await commitEnrollment(client, input, approval);
      console.log(JSON.stringify({ status: 'committed', ...result }));
    } else {
      console.log(JSON.stringify(await inspectEnrollmentOutcome(client, input)));
    }
  } finally { await client.end(); }
}
main().catch(error => {
  // Driver/CLI errors can contain credentials or private row data. Emit only
  // our bounded reason codes, never raw nested process/database exceptions.
  const reason = error instanceof Error && /^ENROLLMENT_[A-Z_]+$/.test(error.message)
    ? error.message : 'ENROLLMENT_FAILED_OUTCOME_REQUIRES_INSPECTION';
  console.error(reason); process.exitCode = 1;
});
