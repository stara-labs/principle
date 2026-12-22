import {
  approvedScope, approvedTarget, collectIds, observeReceipt, requireCheck, requireSeparateRestore,
  type Scope, type Target,
} from './checker.ts';
import * as cloud from './cloud.ts';
import { parseLogins, parseOwner } from './passfile.ts';

type Approval = { instance: string; expiresAt: number } & (
  | { mode: 'source-ids'; target: Scope }
  | { mode: 'restore-ids'; target: Scope }
  | { mode: 'capture'; target: Target }
  | { mode: 'compare'; target: Target; source: Target; receipt: string }
);

function jobMode(env: NodeJS.ProcessEnv): cloud.Mode {
  const execution = env.CLOUD_RUN_EXECUTION;
  const job = env.CLOUD_RUN_JOB;
  requireCheck(!!job && !!execution && execution.startsWith(job + '-'));
  requireCheck(/^[a-z0-9]{1,20}$/.test(execution.slice(job.length + 1)));
  requireCheck(env.CLOUD_RUN_TASK_COUNT === '1' && env.CLOUD_RUN_TASK_INDEX === '0');
  requireCheck(env.CLOUD_RUN_TASK_ATTEMPT === '0');
  const forbidden = /^(PG|DATABASE_URL|CLOUD_SQL_INSTANCE|GCE_METADATA_|GOOGLE_APPLICATION_CREDENTIALS)/;
  requireCheck(!Object.keys(env).some(key => forbidden.test(key)));
  for (const mode of ['source-ids', 'capture', 'restore-ids', 'compare'] as const) {
    if (job === 'principle-staging-baseline-' + mode) return mode;
  }
  throw new Error('Unrecognized staging job');
}

function readApproval(mode: cloud.Mode, raw: string): Approval {
  const { target: input, instance, expiresAt, ...extra } = JSON.parse(raw);
  requireCheck(Number.isSafeInteger(expiresAt) && expiresAt > Date.now());
  if (mode === 'capture' || mode === 'source-ids') {
    requireCheck(instance === 'principle-staging-app');
  } else {
    const restore = /^principle-staging-restore-[a-z0-9][a-z0-9-]{0,35}[a-z0-9]$/;
    requireCheck(typeof instance === 'string' && restore.test(instance));
  }
  if (mode !== 'compare') requireCheck(Object.keys(extra).length === 0);
  if (mode === 'source-ids' || mode === 'restore-ids') {
    return { mode, instance, expiresAt, target: approvedScope(input) };
  }
  const target = approvedTarget(input);
  if (mode === 'capture') return { mode, instance, expiresAt, target };

  const { source: sourceInput, receipt, ...unknown } = extra;
  requireCheck(Object.keys(unknown).length === 0);
  const source = approvedTarget(sourceInput);
  requireSeparateRestore(source, target);
  requireCheck(typeof receipt === 'string' && /^staging-002:[0-9a-f]{64}\n$/.test(receipt));
  return { mode, instance, expiresAt, target, source, receipt };
}

function prepareCheck(approval: Approval, passwords: string) {
  const { instance, target } = approval;
  if (approval.mode === 'source-ids' || approval.mode === 'restore-ids') {
    const owner = parseOwner(passwords, instance, target.port, target.owner);
    return async (stream: Stream, progress: Progress) => {
      progress('owner catalog IDs');
      return { target: await collectIds(target, stream, owner) };
    };
  }
  const logins = parseLogins(passwords, instance, target.port, target.owner);
  const source = approval.mode === 'compare' ? approval.source : approval.target;
  return async (stream: Stream, progress: Progress) => {
    const receipt = await observeReceipt(source, approval.target, { logins, stream }, progress);
    if (approval.mode === 'compare') {
      progress('source and restore comparison');
      requireCheck(receipt === approval.receipt);
    }
    return { target, sourceReference: source.reference, receipt };
  };
}

type Stream = Awaited<ReturnType<typeof cloud.privateAccess>>['stream'];
type Progress = (phase: string) => void;

async function runJob(env: NodeJS.ProcessEnv, io: typeof cloud) {
  let phase = 'configuration';
  try {
    const mode = jobMode(env);
    phase = 'workload identity';
    await io.verifyRuntime(mode);
    phase = 'approved inputs';
    const [raw, passwords] = await Promise.all([io.readSecret('approval'), io.readSecret('logins')]);
    const approval = readApproval(mode, raw);
    const { target, instance, expiresAt } = approval;
    const check = prepareCheck(approval, passwords);

    phase = 'private connection';
    const access = await io.privateAccess(instance);
    let evidence;
    try {
      requireCheck(typeof access.stream === 'function' && Date.now() < expiresAt);
      const stream = () => {
        requireCheck(Date.now() < expiresAt);
        return access.stream();
      };
      evidence = await check(stream, current => { phase = current; });
    } finally {
      access.close();
    }

    phase = 'protected receipt';
    requireCheck(Date.now() < expiresAt);
    const result = JSON.stringify({ mode, execution: env.CLOUD_RUN_EXECUTION, instance, ...evidence });
    await io.storeEvidence(mode, target.reference, result, expiresAt);
    return { ok: true, message: 'Staging 002 check recorded. Independent review required.' };
  } catch {
    return { ok: false, message: 'Staging 002 job held at ' + phase + '.' };
  }
}

if (import.meta.main) {
  const result = await runJob(process.argv.length === 2 ? process.env : {}, cloud);
  if (result.ok) {
    console.log(result.message);
  } else {
    console.error(result.message);
    process.exitCode = 1;
  }
}

export { runJob };
